/**
 * Second, independent way of reading chat commands: every ~1.5 s the session reads the page's *visible text* (what a
 * person would see) and looks for lines that start with the command prefix. It needs no knowledge of the meeting
 * client's markup, so it keeps working when class names change, when chat lives in a shadow DOM, or when the in-page
 * observer is not running at all. The in-page observer (chatObserver.js) stays the primary reader because it also knows
 * who wrote a message.
 *
 * This class decides which lines are NEW and makes sure a command is reported once even when both readers see it.
 * Counts never decrease: a virtualised chat list that scrolls an old "#next" back into view must not replay it.
 */
export class CommandCounter {
  constructor({ dupWindowMs = 3000 } = {}) {
    this.known = new Map(); // line -> occurrences already accounted for (history + reported by either reader)
    this.polled = new Map(); // line -> when the poller last reported it
    this.dupWindowMs = dupWindowMs;
  }

  static count(lines) {
    const m = new Map();
    for (const l of lines) m.set(l, (m.get(l) || 0) + 1);
    return m;
  }

  /** Whatever is on screen now is history, not new commands. */
  baseline(lines) {
    for (const [l, n] of CommandCounter.count(lines)) this.known.set(l, Math.max(this.known.get(l) || 0, n));
  }

  /** Lines seen by a poll that nobody has reported yet (one entry per new occurrence). */
  fresh(lines, now = Date.now()) {
    const out = [];
    for (const [l, n] of CommandCounter.count(lines)) {
      const k = this.known.get(l) || 0;
      if (n > k) {
        for (let i = k; i < n; i++) out.push(l);
        this.known.set(l, n);
        this.polled.set(l, now);
      }
    }
    return out;
  }

  /**
   * The in-page observer reports a command. True = deliver it. False = the poller already delivered this very text a
   * moment ago (same occurrence seen by both readers); if it was really a second occurrence, the next poll finds it.
   */
  acceptFromObserver(line, now = Date.now()) {
    if (now - (this.polled.get(line) || -Infinity) < this.dupWindowMs) return false;
    this.known.set(line, (this.known.get(line) || 0) + 1);
    return true;
  }

  reset() {
    this.known.clear();
    this.polled.clear();
  }
}

/**
 * Runs inside the page: visible-text lines that start with `prefix`. `innerText` follows the rendered tree but skips
 * shadow DOM, so open shadow roots are walked too. Must stay self-contained (it is serialised into the page).
 */
export function visibleCommandLines(prefix) {
  const out = [];
  const take = (text) => {
    for (const raw of String(text || '').split('\n')) {
      const l = raw.trim();
      if (l.startsWith(prefix)) out.push(l.slice(0, 400));
    }
  };
  const walk = (root) => {
    if (root === document) take(document.body && document.body.innerText);
    else for (const c of root.children) take(c.innerText);
    for (const e of root.querySelectorAll('*')) if (e.shadowRoot) walk(e.shadowRoot);
  };
  walk(document);
  return out;
}

/** Runs inside the page: what the chat reader can see here (for the self-test / diagnostics). Self-contained. */
export function chatProbe(marker) {
  let text = '';
  let shadowHosts = 0;
  const walk = (root) => {
    if (root === document) text += '\n' + String((document.body && document.body.innerText) || '');
    else for (const c of root.children) text += '\n' + String(c.innerText || '');
    for (const e of root.querySelectorAll('*')) {
      if (e.shadowRoot) {
        shadowHosts++;
        walk(e.shadowRoot);
      }
    }
  };
  try {
    walk(document);
  } catch (e) {
    /* ignore */
  }
  const mt = window.__mt;
  const probe = window.__mtProbe ? window.__mtProbe() : null;
  return {
    url: location.href.slice(0, 100),
    textLength: text.length,
    sawOwnMessage: marker ? text.indexOf(marker) !== -1 : null,
    observerInstalled: !!mt,
    observerArmed: !!(mt && mt.armed),
    observerSpecMatches: probe ? probe.specMatches : null,
    shadowHosts,
  };
}
