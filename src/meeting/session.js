import { EventEmitter } from 'node:events';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import { chromium } from 'playwright';
import { config } from '../config.js';
import { getLog } from '../log.js';
import { sleep, truncate, redactUrl } from '../util.js';
import { assertSafeUrl } from '../audio/netguard.js';
import { createPlatform } from './platforms/index.js';
import { observerInitScript } from './chatObserver.js';
import { framesOf, findVisible } from './helpers.js';
import { CommandCounter, visibleCommandLines, chatProbe } from './cmdPoll.js';
import { audioPatchScript } from './audioPatch.js';

const log = getLog('meeting');
const VIEWPORT = { width: 1280, height: 800 };
const MAX_CHAT_QUEUE = 20;
const SELF_TEST_MARKER = 'MeetTunes is here'; // part of the greeting the bot posts right after joining

/** Reject after `ms` so one stuck browser call can never wedge the bot (the call itself may keep running). */
const withTimeout = (p, ms, what = 'operation') =>
  new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`${what} timed out`)), ms);
    Promise.resolve(p).then(
      (v) => (clearTimeout(t), resolve(v)),
      (e) => (clearTimeout(t), reject(e)),
    );
  });

/**
 * Owns one Chromium instance and one meeting. Emits:
 *  - 'status'  ({state, detail, platform, ...})
 *  - 'chat'    ({sender, text, mode})        messages seen in the meeting chat
 *  - 'left'    (reason)
 * States: idle -> starting -> joining -> lobby -> joined -> leaving -> idle (or error)
 */
export class MeetingSession extends EventEmitter {
  constructor({ getPrefix }) {
    super();
    this.getPrefix = getPrefix;
    this.gen = 0; // bumped per join; callbacks from an older session are ignored
    this.reset();
    this.sendQueue = Promise.resolve();
    this.lock = Promise.resolve(); // see _exclusive()
    this.queued = 0;
    this.recentSent = [];
    this.warnedGeneric = false;
  }

  reset() {
    this.context = null;
    this.page = null;
    this.platform = null;
    this.abort = null;
    this.monitor = null;
    this.chatArmed = false;
    this.joinedOnce = false;
    this.counter = new CommandCounter();
    this.chatPoll = null;
    this.selfTestTimer = null;
    this.polling = false;
    this.warnedPoll = false;
    this.closing = false;
    this.info = { state: 'idle', detail: '', platform: null, url: null, displayName: null, since: Date.now(), chatMode: null, error: null };
  }

  get state() {
    return this.info.state;
  }
  get active() {
    return !['idle', 'error'].includes(this.info.state);
  }

  _set(state, detail = '', extra = {}) {
    this.info = { ...this.info, state, detail, since: Date.now(), error: state === 'error' ? detail : null, ...extra };
    log.info(`${state}${detail ? ': ' + detail : ''}`);
    this.emit('status', this.snapshot());
  }

  snapshot() {
    return { ...this.info, chatArmed: this.chatArmed };
  }

  // ---- join -----------------------------------------------------------------------------------
  async join({ url, displayName }) {
    if (this.active) throw new Error('Already in (or joining) a meeting - leave first');
    const platform = createPlatform(url);
    if (platform.id !== 'mock') await assertSafeUrl(url); // no private / loopback / non-http meeting links
    if (this.active) throw new Error('Already in (or joining) a meeting - leave first'); // re-check after the await
    this.reset();
    const gen = ++this.gen;
    this.platform = platform;
    this.abort = new AbortController();
    this._set('starting', 'Launching browser...', { platform: platform.id, platformLabel: platform.label, url: redactUrl(url), displayName });
    try {
      await this._launch(gen);
      const ctx = {
        page: this.page,
        url,
        displayName,
        guestEmail: process.env.GUEST_EMAIL || 'meettunes@example.com',
        timeoutMs: config.browser.joinTimeoutMs,
        signal: this.abort.signal,
        log,
        setStatus: (s, d) => gen === this.gen && this._set(s, d),
      };
      this._set('joining', `Opening ${platform.label}...`);
      await platform.join(ctx);
      if (this.abort.signal.aborted) throw new Error('Cancelled');
      await this._armChat();
      this.joinedOnce = true;
      this._set('joined', 'In the meeting', { chatMode: this.chatArmed ? 'armed' : 'unavailable' });
      this._startMonitor(gen);
      this._startChatPoll(gen);
      if (config.audio.musicMode) this._musicMode(gen).catch((e) => log.warn(`music mode: ${e.message}`));
      this.selfTestTimer = setTimeout(() => this._selfTest(gen).catch(() => {}), 8000);
    } catch (e) {
      if (gen !== this.gen) throw e; // superseded; someone else owns the state now
      const cancelled = this.abort?.signal.aborted;
      const msg = cancelled ? 'Cancelled' : e.message;
      log.error(`join failed: ${msg}`);
      await this._closeBrowser();
      if (cancelled) {
        this.reset();
        this.emit('status', this.snapshot());
        this.emit('left', 'Cancelled');
      } else this._set('error', msg);
      if (!cancelled) throw e;
    }
  }

  async _launch(gen) {
    await fs.mkdir(config.profileDir, { recursive: true });
    const env = { ...process.env };
    if (config.audio.sink === 'pulse') {
      env.PULSE_SOURCE = config.audio.pulseMic; // what Chromium records from = our virtual microphone
      env.PULSE_SINK = config.audio.pulseOut; // where meeting audio goes (a dead-end sink; avoids feedback)
    }
    const args = [
      '--use-fake-ui-for-media-stream',
      '--autoplay-policy=no-user-gesture-required',
      '--disable-blink-features=AutomationControlled',
      '--disable-dev-shm-usage',
      '--no-first-run',
      '--no-default-browser-check',
      '--lang=en-US',
      `--window-size=${VIEWPORT.width},${VIEWPORT.height + 90}`,
    ];
    if (config.browser.noSandbox) args.push('--no-sandbox', '--disable-setuid-sandbox');
    this.context = await chromium.launchPersistentContext(config.profileDir, {
      headless: config.browser.headless,
      executablePath: config.browser.executablePath,
      args,
      env,
      viewport: VIEWPORT,
      locale: 'en-US',
      permissions: ['microphone'],
      ignoreDefaultArgs: ['--enable-automation'],
      acceptDownloads: false,
    });
    const context = this.context;
    context.on('close', () => {
      // Only a close we did not cause, for the session that is still current, is a crash.
      if (gen === this.gen && context === this.context && !this.closing && this.active) this._onBrowserGone();
    });
    await this.context.addInitScript(audioPatchScript({ musicMode: config.audio.musicMode }));
    await this.context.addInitScript(observerInitScript(this.platform.chatSpec(this.getPrefix())));
    this.page = this.context.pages()[0] || (await this.context.newPage());
    this.page.on('crash', () => gen === this.gen && !this.closing && this._cleanup('The browser tab crashed'));
    await this.page.exposeFunction('__mtChat', (json) => this._onChatMessage(json));
    // Auto-arm observers in frames created after we joined.
    this.page.on('framenavigated', (f) => this.chatArmed && f.evaluate(() => window.__mtArm?.()).catch(() => {}));
    this.page.on('dialog', (d) => d.dismiss().catch(() => {}));
    // Pop-ups (e.g. "open in app" windows) just get closed.
    this.context.on('page', (p) => {
      if (p !== this.page) p.close().catch(() => {});
    });
  }

  async _armChat() {
    for (const f of framesOf(this.page)) await f.evaluate(() => window.__mtArm?.()).catch(() => {});
    await this._baselinePoll();
    this.chatArmed = true;
  }

  _onBrowserGone() {
    log.warn('browser closed unexpectedly');
    this._cleanup('The browser closed unexpectedly');
  }

  /**
   * Watches the meeting. Decisions are based on the meeting *toolbar* (leave button), never on page text alone:
   * anyone in the chat could type "the meeting has ended" or "waiting room" to make the bot leave.
   */
  _startMonitor(gen) {
    const mon = { missed: 0, audioTries: 0 };
    this.monitor = setInterval(async () => {
      if (gen !== this.gen || !['joined', 'lobby'].includes(this.state) || this.checking) return;
      this.checking = true;
      try {
        await this._exclusive(() => (gen === this.gen ? this._monitorTick(mon) : null));
      } catch (e) {
        log.debug?.(`monitor: ${e.message}`);
      } finally {
        this.checking = false;
      }
    }, config.browser.monitorMs);
  }

  async _monitorTick(mon) {
    const page = this.page;
    if (!page || page.isClosed()) return this._cleanup('The browser page closed');
    if (await this.platform.inMeetingUi(page)) {
      mon.missed = 0;
      if (this.state === 'lobby') this._set('joined', 'Back in the meeting');
      if (!(await this.platform.chatReady(page))) await this._reopenChat();
      // Audio-join prompts (Zoom's "Join Audio by Computer") can appear late; connecting audio is harmless
      // to repeat, unlike un-muting, which must not fight a host who muted the bot on purpose.
      if (mon.audioTries < 6 && (await this.platform.joinAudio(page))) mon.audioTries++;
    } else if (await this.platform.isInLobby(page)) {
      mon.missed = 0;
      if (this.state !== 'lobby') this._set('lobby', 'Moved back to the lobby - waiting to be admitted again');
    } else if (await this.platform.hasEnded(page)) {
      return this._cleanup('The meeting ended (or the bot was removed)');
    } else if (++mon.missed >= 5) {
      return this._cleanup('Lost the meeting UI (call ended?)');
    }
  }

  /**
   * Everything that clicks or types in the meeting page (monitor, chat replies, un-mute, leave, Live-view input)
   * shares ONE mouse and keyboard. Run those one at a time, or a click on "Unmute" can land in the middle of
   * typing a chat reply and steal its focus.
   */
  _exclusive(fn, timeoutMs = 20000) {
    // The timeout keeps one hung page call from blocking chat replies and Leave forever.
    const run = this.lock.then(() => withTimeout(fn(), timeoutMs, 'page operation'));
    this.lock = run.catch(() => {});
    return run;
  }

  /** Ask the meeting client to un-mute the bot (called when music starts, not continuously). */
  async ensureMic() {
    return this._exclusive(async () => {
      if (this.state !== 'joined' || !this.page) return false;
      await this.platform.joinAudio(this.page);
      return this.platform.ensureMicLive(this.page, { tries: 2 });
    });
  }

  /** Browser-level music settings are always on (audioPatch.js); here: the client's own original-sound switch, best effort. */
  async _musicMode(gen) {
    await sleep(2500); // the toolbar and the audio connection settle first
    const out = await this._exclusive(async () => {
      if (gen !== this.gen || this.state !== 'joined') return null;
      const r = await this.platform.enableMusicMode(this.page);
      await this.platform.ensureMicLive(this.page, { tries: 2 }); // menu clicking must never leave the bot muted
      return r;
    }, 60000);
    if (!out) return;
    const where = this.info.platformLabel || this.info.platform;
    let msg;
    if (out.result === 'switched on') msg = `Music mode: ${where}'s raw-audio option was selected (original sound / browser noise suppression), and voice processing is off in the browser too.`;
    else {
      msg = `Music mode: voice processing is off and stereo high-bitrate audio is requested, but ${where} showed no raw-audio option to select. If the music still sounds thin, open Live view, then Audio settings -> Audio, and pick "Browser built-in noise suppression" (or "Original sound for musicians").`;
      if (out.seen && out.seen.length) msg += ` (Controls seen: ${out.seen.join(' | ').slice(0, 1500)})`;
    }
    log.info(msg);
    this.emit('notice', msg);
  }

  /** Re-open the chat panel; whatever it shows afterwards is history, not new commands. */
  async _reopenChat() {
    if (!(await this.platform.openChat(this.page))) return false;
    await sleep(500);
    for (const f of framesOf(this.page)) await f.evaluate(() => window.__mtRebaseline?.()).catch(() => {});
    await this._baselinePoll();
    return true;
  }

  async leave(reason = 'Left the meeting') {
    if (this.state === 'idle') return;
    if (this.closing) {
      // An earlier Leave is stuck closing the browser: pressing it again forces the browser down.
      log.warn('leave pressed again while the browser is still closing - killing it');
      await this._forceKillBrowser();
      return;
    }
    if (this.abort && !this.joinedOnce && ['starting', 'joining', 'lobby'].includes(this.state)) {
      // Still joining: cancel and tear the browser down so a stuck navigation can't delay it.
      this.abort.abort();
      await this._closeBrowser();
      return;
    }
    this._set('leaving', 'Leaving...');
    const page = this.page;
    if (page && !page.isClosed()) {
      // Leave like a person (see Platform.leave) so the meeting does not keep a ghost participant. The click is
      // serialised with other page input, but a stuck chat/monitor operation must not hold the bot in the call:
      // if the lock is not ours within 3 s, click directly.
      let started = false;
      let result = null;
      this._exclusive(async () => {
        started = true;
        return this.platform.leave(page);
      }, 25000).then((r) => (result = r), () => (result = false));
      const t0 = Date.now();
      while (result === null && (started || Date.now() - t0 < 3000) && Date.now() - t0 < 28000) await sleep(100);
      if (result === null && !started) result = await withTimeout(this.platform.leave(page), 15000, 'leave').catch(() => false);
      log.info(result ? 'left the meeting through the client (clean leave)' : 'could not confirm a clean leave - closing the browser');
    }
    await this._cleanup(reason);
  }

  /** Idempotent: browser close, monitor and a manual leave can all race to end the session. */
  async _cleanup(reason) {
    if (this.closing) return;
    this.closing = true;
    clearInterval(this.monitor);
    this.monitor = null;
    const platform = this.info.platform;
    await this._closeBrowser();
    this.reset();
    this.emit('status', this.snapshot());
    this.emit('left', reason);
    log.info(`session ended: ${reason} (${platform})`);
  }

  async _closeBrowser() {
    const ctx = this.context;
    this.context = null;
    this.page = null;
    this.chatArmed = false;
    clearInterval(this.chatPoll);
    clearTimeout(this.selfTestTimer);
    this.chatPoll = this.selfTestTimer = null;
    if (!ctx) return;
    // A wedged Chromium must not leave the bot "in the meeting" forever: give it a few seconds, then kill it.
    const closed = await Promise.race([ctx.close().then(() => true, () => true), sleep(6000).then(() => false)]);
    if (!closed) {
      log.warn('the browser did not close in time - killing it');
      await this._forceKillBrowser();
    }
  }

  /** Best effort: SIGKILL every Chromium process that uses our profile directory. */
  _forceKillBrowser() {
    return new Promise((resolve) => execFile('pkill', ['-9', '-f', '--', `--user-data-dir=${config.profileDir}`], () => resolve()));
  }

  // ---- chat -----------------------------------------------------------------------------------
  _onChatMessage(json) {
    let m;
    try {
      m = JSON.parse(json);
    } catch {
      return;
    }
    if (!m.text) return;
    if (m.mode === 'generic' && !this.warnedGeneric) {
      this.warnedGeneric = true;
      log.warn(`${this.info.platform}: chat read through the generic fallback (the platform's chat selectors did not match). Commands work, but the sender may be unknown (so ALLOWLIST cannot match). Use Live view / the selectors override to tune it.`);
    }
    // The text poller may already have delivered this very command (both readers see the same message).
    const first = m.text.split('\n')[0].trim();
    if (first.startsWith(this.getPrefix()) && !this.counter.acceptFromObserver(first)) return;
    // Ignore echoes of what the bot itself posted.
    const lines = m.text.split('\n').map((l) => l.trim());
    if (this.recentSent.length && lines.every((l) => this.recentSent.includes(l))) return;
    this.emit('chat', { sender: m.sender || '', text: m.text, mode: m.mode });
  }

  /** Post text to the meeting chat. Multi-line text becomes one multi-line message. Serialised + rate limited. */
  sendChat(text) {
    const prefix = this.getPrefix();
    const lines = String(text)
      .split('\n')
      .map((l) => truncate(l, 400))
      // A reply line must never look like a command, or the generic observer could re-trigger on it.
      .map((l) => (l.trimStart().startsWith(prefix) ? `- ${l.trimStart()}` : l));
    if (this.queued >= MAX_CHAT_QUEUE) return this.sendQueue; // chat is wedged or flooded; don't pile up
    this.queued++;
    this.recentSent.push(...lines.map((l) => l.trim()));
    this.recentSent = this.recentSent.slice(-60);
    this.sendQueue = this.sendQueue
      .then(() => this._sendWithRetry(lines))
      .catch((e) => log.warn(`could not send chat message: ${e.message}`))
      .then(() => sleep(700))
      .finally(() => this.queued--);
    return this.sendQueue;
  }

  /** The panel can close or re-render between "is it open?" and typing: retry a few times, re-opening each time. */
  async _sendWithRetry(lines, attempts = 4) {
    let last;
    for (let i = 0; i < attempts; i++) {
      try {
        return await this._exclusive(() => this._sendNow(lines));
      } catch (e) {
        last = e;
        if (this.state !== 'joined') break;
        await sleep(400);
      }
    }
    throw last;
  }

  async _sendNow(lines) {
    if (this.state !== 'joined') throw new Error('not in a meeting');
    const page = this.page;
    if (!(await this.platform.chatReady(page))) await this._reopenChat();
    const input = await findVisible(page, this.platform.sel.chat.input);
    if (!input) throw new Error('chat input not found (see Live View / selectors override)');
    await input.click({ timeout: 1500 }); // an element that vanished will not come back: fail fast and retry
    // A previous attempt may have left text behind (panel closed before Enter): never send it twice.
    await page.keyboard.press('Control+A');
    await page.keyboard.press('Backspace');
    for (let i = 0; i < lines.length; i++) {
      if (i) await page.keyboard.press('Shift+Enter');
      if (lines[i]) await page.keyboard.insertText(lines[i]);
    }
    // Typing into a panel that just closed does not throw - the text simply goes nowhere. Check, so the retry kicks in.
    if (!(await input.isVisible().catch(() => false))) throw new Error('chat panel closed while typing');
    const sendBtn = this.platform.sel.chat.send.length ? await findVisible(page, this.platform.sel.chat.send) : null;
    if (sendBtn) await sendBtn.click({ timeout: 3000 }).catch(() => page.keyboard.press('Enter'));
    else await page.keyboard.press('Enter');
    // If the box still holds our text, the message was not sent (panel closed before Enter, send ignored).
    await sleep(120);
    const left = await input.evaluate((el) => (el.value ?? el.innerText ?? '').trim()).catch(() => ''); // gone/re-rendered = sent
    if (left && lines.some((l) => l && left.includes(l.slice(0, 20)))) throw new Error('chat message was not sent');
  }

  async setPrefix(prefix) {
    if (!this.page) return;
    for (const f of framesOf(this.page)) await f.evaluate((p) => window.__mtSetPrefix?.(p), prefix).catch(() => {});
    this.counter.reset(); // lines are counted per prefix
    await this._baselinePoll(prefix);
  }

  // ---- second chat reader: visible text (see cmdPoll.js) --------------------------------------------
  async _visibleLines(prefix) {
    const out = [];
    let any = false;
    for (const f of framesOf(this.page)) {
      const r = await withTimeout(f.evaluate(visibleCommandLines, prefix), 3000, 'chat text read').catch(() => null);
      if (Array.isArray(r)) {
        any = true;
        out.push(...r);
      }
    }
    return any ? out : null;
  }

  /** Whatever is on screen now is history. */
  async _baselinePoll(prefix = this.getPrefix()) {
    if (!this.page || this.page.isClosed()) return;
    const lines = await this._visibleLines(prefix);
    if (lines) this.counter.baseline(lines);
  }

  _startChatPoll(gen) {
    if (!config.browser.chatPollMs) return;
    this.chatPoll = setInterval(() => this._pollChat(gen).catch(() => {}), config.browser.chatPollMs);
  }

  async _pollChat(gen) {
    if (gen !== this.gen || this.polling || this.state !== 'joined' || !this.page || this.page.isClosed()) return;
    this.polling = true;
    try {
      const lines = await this._visibleLines(this.getPrefix());
      if (!lines || gen !== this.gen) return;
      for (const text of this.counter.fresh(lines)) {
        if (this.recentSent.includes(text)) continue;
        if (!this.warnedPoll) {
          this.warnedPoll = true;
          log.info('chat: a command was read from the visible page text (the in-page chat reader had not reported it). Sender is unknown for those, so ALLOWLIST cannot match them.');
        }
        this.emit('chat', { sender: '', text, mode: 'poll' });
      }
    } finally {
      this.polling = false;
    }
  }

  /** Can the bot see its own greeting in the page? If not, it cannot read anybody else's messages either. */
  async chatDiagnostics(marker = SELF_TEST_MARKER) {
    if (!this.page || this.page.isClosed()) throw new Error('No browser is running');
    const frames = [];
    for (const f of framesOf(this.page)) {
      const probe = await withTimeout(f.evaluate(chatProbe, marker), 3000, 'chat probe').catch((e) => ({ error: e.message }));
      frames.push({ ...probe, url: probe.url || f.url().slice(0, 100) });
    }
    return { platform: this.platform?.id, state: this.state, chatArmed: this.chatArmed, prefix: this.getPrefix(), frames };
  }

  async _selfTest(gen) {
    if (gen !== this.gen || this.state !== 'joined') return;
    const report = await this.chatDiagnostics();
    log.info(`chat self-test: ${JSON.stringify(report.frames)}`);
    if (!report.frames.some((f) => f.sawOwnMessage)) {
      const msg = 'Chat check: the bot cannot see its own greeting in the meeting page, so it may not be able to read commands. Open Live view and make sure the chat panel is open (details: server log, or /api/debug/chat).';
      log.warn(msg);
      this.emit('notice', msg);
    }
  }

  // ---- live view / remote control / diagnostics ------------------------------------------------
  async screenshot() {
    if (!this.page || this.page.isClosed()) return null;
    try {
      return await this.page.screenshot({ type: 'jpeg', quality: 55, timeout: 4000 });
    } catch {
      return null;
    }
  }

  async remote(action) {
    const page = this.page;
    if (!page || page.isClosed()) throw new Error('No browser is running');
    // While joining, the user may be helping (sign-in, captcha) alongside the join loop; once joined, queue behind the bot's own input.
    return this.joinedOnce ? this._exclusive(() => this._remote(page, action)) : this._remote(page, action);
  }

  async _remote(page, action) {
    switch (action.type) {
      case 'click':
        if (![action.x, action.y].every((v) => Number.isFinite(v) && v >= 0 && v <= 1)) throw new Error('bad coordinates');
        await page.mouse.click(action.x * VIEWPORT.width, action.y * VIEWPORT.height);
        break;
      case 'type':
        await page.keyboard.insertText(String(action.text || '').slice(0, 500));
        break;
      case 'key':
        if (!/^[A-Za-z0-9+]{1,30}$/.test(action.key || '')) throw new Error('bad key');
        await page.keyboard.press(action.key);
        break;
      case 'scroll':
        await page.mouse.wheel(0, Math.max(-2000, Math.min(2000, Number(action.dy) || 0)));
        break;
      case 'goto': {
        const u = await assertSafeUrl(String(action.url || '')); // no file:, chrome:, or internal addresses
        await page.goto(u.href, { waitUntil: 'domcontentloaded', timeout: 30000 });
        break;
      }
      default:
        throw new Error('unknown action');
    }
  }

  /** Per-frame look at the chat selectors + trimmed DOM, to help fix selectors when a platform changes. */
  /** What a person could click right now (helps tune selectors for a new client version). */
  async controls() {
    if (!this.page || this.page.isClosed()) throw new Error('No browser is running');
    return { platform: this.platform?.id, controls: await this.platform.visibleControls(this.page) };
  }

  async diagnostics() {
    if (!this.page) throw new Error('No browser is running');
    const frames = [];
    for (const f of framesOf(this.page)) {
      const probe = await f.evaluate(() => window.__mtProbe?.()).catch(() => null);
      const html = await f.evaluate(() => document.body?.innerHTML?.slice(0, 120000) || '').catch(() => '');
      frames.push({ url: f.url().slice(0, 160), probe, htmlLength: html.length, html });
    }
    return { platform: this.platform?.id, state: this.state, chatArmed: this.chatArmed, selectors: this.platform?.sel, frames };
  }
}
