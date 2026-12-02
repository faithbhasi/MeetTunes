import { sleep } from '../../util.js';
import { clickFirst, deepMerge, fillFirst, findVisible, framesOf, isVisible, pollUntil } from '../helpers.js';

/**
 * A Platform knows how to drive one meeting product's *web client*: pre-join screen, lobby, in-meeting
 * toolbar and chat DOM. All DOM knowledge lives in `defaults` (selector lists), which can be patched
 * without code changes through a selectors.json override file - meeting UIs change often.
 *
 * Selector lists use Playwright selector syntax (text=, :has-text(), css). The `chat.message|sender|text|time`
 * entries are evaluated with document.querySelectorAll inside the page, so those must be plain CSS.
 */
/** Confirmation buttons in a generic dialog/menu: used after we clicked the client's Leave, whatever the client calls its buttons. */
export const GENERIC_LEAVE_CONFIRM = ['[role="dialog"] button:has-text("Leave")', '[role="alertdialog"] button:has-text("Leave")', '[role="menu"] [role="menuitem"]:has-text("Leave")'];

/** Switches that mean "original sound / music mode" and are currently OFF (clicking them turns the mode on). */
export const GENERIC_MUSIC_MODE = [
  'text=/turn on original sound/i',
  '[role="menuitemcheckbox"][aria-checked="false"]:has-text("Original sound")',
  '[role="switch"][aria-checked="false"]:has-text("Original sound")',
  '[role="checkbox"][aria-checked="false"]:has-text("Original sound")',
  '[role="menuitemcheckbox"][aria-checked="false"]:has-text("Music mode")',
  '[role="switch"][aria-checked="false"]:has-text("Music mode")',
  '[role="checkbox"][aria-checked="false"]:has-text("Music mode")',
  '[role="switch"][aria-checked="false"]:has-text("High fidelity")',
  '[role="checkbox"][aria-checked="false"]:has-text("High fidelity")',
];

export class Platform {
  static id = 'generic';
  static label = 'Generic web meeting';
  static experimental = false;
  static matches() {
    return true;
  }

  static defaults = {
    cookie: ['#onetrust-accept-btn-handler', 'button:has-text("Accept all")', 'button:has-text("Accept cookies")'],
    continueInBrowser: [],
    nameInput: ['input[autocomplete="name"]', 'input[placeholder*="name" i]', 'input[aria-label*="name" i]', 'input[name*="name" i]'],
    emailInput: [],
    camOff: [],
    micOn: [],
    audioJoin: [],
    joinButton: ['button:has-text("Join now")', 'button:has-text("Join meeting")', 'button:has-text("Join")', 'button:has-text("Continue")'],
    inMeeting: ['button[aria-label*="Leave" i]', 'button[aria-label*="Hang up" i]', 'button:has-text("Leave")'],
    lobby: ['text=/waiting for the host|let you in|admit you|waiting room|waiting to be admitted/i'],
    ended: ['text=/meeting (has )?ended|you.ve been removed|you were removed|call ended/i'],
    leave: ['button[aria-label*="Leave" i]', 'button[aria-label*="Hang up" i]', 'button:has-text("Leave")'],
    unmute: [],
    unmuteKey: '', // keyboard shortcut that un-mutes, only used when the Unmute button is visibly still there
    // Routes to the client's own "original sound / music mode" switch (see enableMusicMode). Default: the switch is already visible.
    musicMode: { paths: [[GENERIC_MUSIC_MODE]] },
    leaveConfirm: GENERIC_LEAVE_CONFIRM, // second click some clients need after Leave ("Leave Meeting")
    chat: { open: [], message: '', sender: '', text: '', time: '', idAttr: '', input: [], send: [] },
  };

  constructor(overrides = {}) {
    this.sel = deepMerge(this.constructor.defaults, overrides);
    this.id = this.constructor.id;
    this.label = this.constructor.label;
    this.lastJoinClick = 0;
  }

  /** Rewrite the pasted link into the one that opens the browser client, if needed. */
  normalizeUrl(url) {
    return url;
  }

  chatSpec(prefix) {
    const c = this.sel.chat;
    return { message: c.message, sender: c.sender, text: c.text, time: c.time, idAttr: c.idAttr, prefix };
  }

  async isInMeeting(page) {
    return (await isVisible(page, this.sel.inMeeting)) && !(await isVisible(page, this.sel.lobby));
  }
  /** Toolbar-only check (no text patterns): what the monitor trusts, because chat text can't fake a button. */
  async inMeetingUi(page) {
    return isVisible(page, this.sel.inMeeting);
  }
  async isInLobby(page) {
    return isVisible(page, this.sel.lobby);
  }
  async hasEnded(page) {
    return isVisible(page, this.sel.ended);
  }

  /** One pass of the pre-join automation. Every step is idempotent and only acts on what's visible. */
  async prejoinStep(ctx) {
    const { page, displayName } = ctx;
    const s = this.sel;
    await clickFirst(page, s.cookie, { timeout: 1500 });
    await clickFirst(page, s.continueInBrowser);
    const named = await fillFirst(page, s.nameInput, displayName);
    if (s.emailInput.length) await fillFirst(page, s.emailInput, ctx.guestEmail);
    await clickFirst(page, s.camOff, { timeout: 1500 });
    await clickFirst(page, s.micOn, { timeout: 1500 });
    await clickFirst(page, s.audioJoin, { timeout: 2500 });
    // Join button: throttled, and wait a beat after typing the name so the form validates.
    if (Date.now() - this.lastJoinClick > 4000) {
      if (named) await sleep(600);
      if (await clickFirst(page, s.joinButton)) this.lastJoinClick = Date.now();
    }
  }

  async join(ctx) {
    const { page, signal, setStatus, log } = ctx;
    const url = this.normalizeUrl(ctx.url);
    log.info(`opening ${url}`);
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
    const started = Date.now();
    let lastState = '';
    for (;;) {
      if (signal.aborted) throw new Error('Cancelled');
      if (await this.isInMeeting(page)) break;
      if (await this.hasEnded(page)) throw new Error('The meeting has ended or the host denied entry');
      let state;
      if (await this.isInLobby(page)) state = 'lobby';
      else {
        state = 'joining';
        try {
          await this.prejoinStep(ctx);
        } catch (e) {
          log.debug?.(`prejoin step: ${e.message}`);
        }
      }
      if (state !== lastState) {
        setStatus(state, state === 'lobby' ? 'Waiting for the host to admit the bot...' : 'Filling in the pre-join screen...');
        lastState = state;
      }
      if (Date.now() - started > ctx.timeoutMs) {
        throw new Error('Timed out waiting to get into the meeting (open Live View to see where it is stuck)');
      }
      await sleep(900);
    }
    await this.afterJoin(ctx);
  }

  /** Once inside: make sure the mic is live and the chat panel is open. */
  async afterJoin(ctx) {
    await sleep(1500);
    // Zoom asks "Join Audio by Computer" only after you are in; without it the bot has no microphone at all.
    // One immediate try; if the prompt shows up later, the monitor clicks it (see MeetingSession._startMonitor).
    // Join unmuted: connect audio, then keep clicking Unmute until the button is gone (the toolbar can still be
    // settling right after joining, so one click is not enough).
    await this.joinAudio(ctx.page);
    await pollUntil(async () => {
      await this.joinAudio(ctx.page);
      return this.ensureMicLive(ctx.page, { tries: 1 });
    }, { timeout: 8000, interval: 700, signal: ctx.signal });
    await this.openChat(ctx.page);
    await sleep(1200); // let any chat history render so it is baselined, not replayed as commands
  }

  /** Connect computer audio if the client shows a prompt for it. Returns true if something was clicked. */
  async joinAudio(page) {
    return this.sel.audioJoin.length ? clickFirst(page, this.sel.audioJoin, { timeout: 2000 }) : false;
  }

  async ensureMicOn(page) {
    return this.sel.unmute.length ? clickFirst(page, this.sel.unmute, { timeout: 2000 }) : false;
  }

  /**
   * Un-mute and CHECK that it worked: the client's Unmute button must be gone afterwards. Returns true when the mic is
   * live (or there is nothing to un-mute), false when it is still muted after `tries` attempts.
   */
  async ensureMicLive(page, { tries = 3 } = {}) {
    const stillMuted = () => isVisible(page, this.sel.unmute);
    if (!this.sel.unmute.length) return true;
    for (let i = 0; i < tries; i++) {
      if (!(await stillMuted())) return true;
      await clickFirst(page, this.sel.unmute, { timeout: 2000 });
      await pollUntil(async () => !(await stillMuted()), { timeout: 1500, interval: 150 });
      if (!(await stillMuted())) return true;
      // Last resort: the client's own shortcut - only because the Unmute button is still visibly there (so we are muted).
      if (i === tries - 1 && this.sel.unmuteKey) {
        await page.keyboard.press(this.sel.unmuteKey).catch(() => {});
        await pollUntil(async () => !(await stillMuted()), { timeout: 1500, interval: 150 });
      }
    }
    return !(await stillMuted());
  }

  async chatReady(page) {
    return isVisible(page, this.sel.chat.input);
  }

  async openChat(page) {
    if (await this.chatReady(page)) return true;
    if (this.sel.chat.open.length && (await clickFirst(page, this.sel.chat.open, { timeout: 2500 }))) {
      // Return as soon as the input shows up (a fixed sleep is slow, and a panel that closes again is then missed).
      return !!(await pollUntil(() => this.chatReady(page), { timeout: 1500, interval: 100 }));
    }
    return false;
  }

  /**
   * Best effort: switch on the client's own "original sound for musicians" / music mode. `sel.musicMode.paths` is a list
   * of routes; a route is a list of steps and a step is a list of alternative selectors, clicked in order (e.g. open the
   * audio menu -> Audio settings -> Audio tab -> "Original sound for musicians"). The first route that completes wins.
   * Returns { result: 'switched on' | 'not found', seen } - `seen` lists the controls that were visible where the best
   * route stopped, so a stale route can be fixed from the UI notice / log instead of by guessing.
   */
  async enableMusicMode(page) {
    const routes = (this.sel.musicMode && this.sel.musicMode.paths) || [];
    let seen = null;
    let bestDepth = 0;
    for (const route of routes) {
      let done = 0;
      for (const step of route) {
        if (step && !Array.isArray(step) && step.choose) {
          // { label, choose }: pick the option called `choose` in the setting called `label`
          if (!(await pollUntil(() => this.chooseOption(page, step), { timeout: 2500, interval: 400 }))) break;
          done++;
          await sleep(600);
          continue;
        }
        const el = await pollUntil(() => findVisible(page, step), { timeout: 1500, interval: 150 });
        if (!el) break;
        if (!(await el.click({ timeout: 2000 }).then(() => true, () => false))) break;
        done++;
        await sleep(600);
      }
      const ok = done === route.length && route.length > 0;
      if (!ok && done > bestDepth) {
        bestDepth = done;
        seen = await this.visibleControls(page);
      }
      await this.closeOverlays(page);
      if (ok) return { result: 'switched on', seen: null };
    }
    return { result: 'not found', seen };
  }

  /**
   * Choose the option whose text contains `choose` for the setting called `label`. Handles the three ways settings
   * pages show a choice: options already visible (radios/pills), a native <select>, or a custom dropdown that opens
   * from the button next to its label. Returns true when the option was clicked / selected.
   */
  async chooseOption(page, { label = '', choose }) {
    const q = (t) => JSON.stringify(String(t)); // quoted for :has-text()
    const optionSel = [`[role="option"]:has-text(${q(choose)})`, `[role="menuitem"]:has-text(${q(choose)})`, `[role="menuitemradio"]:has-text(${q(choose)})`, `[role="radio"]:has-text(${q(choose)})`, `label:has-text(${q(choose)})`, `li:has-text(${q(choose)})`, `button:has-text(${q(choose)})`, `div:text-is(${q(choose)})`, `span:text-is(${q(choose)})`, `xpath=//*[normalize-space(text())=${q(choose)}]/ancestor-or-self::*[.//input[@type="radio"]][1]//input[@type="radio"]`];
    const clickOption = async () => {
      const el = await findVisible(page, optionSel);
      return !!el && (await el.click({ timeout: 2000 }).then(() => true, () => false));
    };
    const re = new RegExp(String(choose).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    // 1. a native <select> that offers the option
    for (const f of framesOf(page)) {
      const selects = f.locator('select');
      const n = Math.min(await selects.count().catch(() => 0), 8);
      for (let i = 0; i < n; i++) {
        const s = selects.nth(i);
        if (!(await s.isVisible().catch(() => false))) continue;
        const hit = (await s.locator('option').allInnerTexts().catch(() => [])).find((t) => re.test(t));
        if (hit && (await s.selectOption({ label: hit }, { timeout: 2000 }).then(() => true, () => false))) return true;
      }
    }
    // 2. the option is already visible (radios / segmented choice)
    if (await clickOption()) return true;
    // 3. a custom dropdown: open it from the control right after its label, then pick the option
    if (label) {
      for (const f of framesOf(page)) {
        const labelEl = f.locator(`:text-is(${q(label)})`).filter({ visible: true }).first(); // hidden duplicates (templates) must not win
        if (!(await labelEl.isVisible().catch(() => false))) continue;
        const opener = labelEl.locator('xpath=following::*[self::button or @role="combobox" or @aria-haspopup][1]');
        if (await opener.click({ timeout: 2000 }).then(() => true, () => false)) {
          await sleep(400);
          if (await clickOption()) return true;
        }
      }
    }
    return false;
  }

  /** Labels of the visible buttons / menu items / tabs / switches (what a person could click right now). */
  async visibleControls(page) {
    const out = new Set();
    for (const f of framesOf(page)) {
      const labels = await f
        .evaluate(() => {
          const sel = 'button,[role=menuitem],[role=menuitemradio],[role=menuitemcheckbox],[role=tab],[role=radio],[role=checkbox],[role=switch],[role=option],label,a';
          const res = [];
          for (const e of document.querySelectorAll(sel)) {
            const r = e.getBoundingClientRect();
            if (r.width < 2 || r.height < 2) continue;
            const t = (e.getAttribute('aria-label') || e.innerText || '').replace(/\s+/g, ' ').trim();
            if (t && t.length <= 60) res.push(t);
          }
          return res;
        })
        .catch(() => []);
      for (const l of labels) out.add(l);
    }
    return [...out].slice(0, 60);
  }

  /** Close menus / settings dialogs we opened (Escape, then a visible Close button). */
  async closeOverlays(page) {
    await page.keyboard.press('Escape').catch(() => {});
    await sleep(200);
    await clickFirst(page, ['[role="dialog"] button[aria-label*="close" i]', '.zm-modal button[aria-label*="close" i]', 'button.zm-modal-close'], { timeout: 800 });
    await page.keyboard.press('Escape').catch(() => {});
    await sleep(200);
  }

  /** Meeting toolbars (Zoom's footer) hide themselves when the mouse is idle; a click on a hidden toolbar does nothing. */
  async revealToolbar(page) {
    const v = page.viewportSize();
    if (v) await page.mouse.move(v.width / 2, v.height - 30, { steps: 4 }).catch(() => {});
    await sleep(250);
  }

  /**
   * Leave the call the way a person would (reveal the toolbar, click Leave, confirm), so the client tells the meeting
   * we left - closing the browser instead leaves a "ghost" participant behind for a minute or more.
   * Returns true once the in-call UI is gone.
   */
  async leave(page) {
    for (let attempt = 0; attempt < 2; attempt++) {
      await this.revealToolbar(page);
      await clickFirst(page, this.sel.leave, { timeout: 2000 });
      if (this.sel.leaveConfirm.length) {
        await pollUntil(() => isVisible(page, this.sel.leaveConfirm), { timeout: 2000, interval: 150 });
        await clickFirst(page, this.sel.leaveConfirm, { timeout: 2000 });
      }
      const gone = await pollUntil(async () => !(await isVisible(page, this.sel.inMeeting)), { timeout: 5000, interval: 300 });
      if (gone) {
        await sleep(800); // let the client's "I left" message reach the server before the browser goes away
        return true;
      }
    }
    return false;
  }
}
