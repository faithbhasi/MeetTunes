import { Platform, GENERIC_LEAVE_CONFIRM, GENERIC_MUSIC_MODE } from './base.js';
import { deepMerge } from '../helpers.js';

// The arrow next to the microphone button, and the "More" button of the footer.
const AUDIO_CARET = ['#audioOptionMenu', 'button[aria-label*="audio settings" i]', 'button[aria-label*="audio controls" i]', 'button[aria-label*="more audio" i]', 'button[aria-label*="audio option" i]', 'button.join-audio-container__btn + button', '.join-audio-container button:not([aria-label*="mute" i])'];
const MORE_BUTTON = ['button[aria-label="More" i]', 'button[aria-label*="more meeting controls" i]', '#moreButton'];
const SETTINGS_ITEM = ['[role="menuitem"]:has-text("Audio settings")', '[role="menuitem"]:has-text("Settings")', 'li:has-text("Audio settings")', 'a:has-text("Audio settings")', 'button:has-text("Audio settings")', 'text=/^\\s*Audio settings\\s*$/i'];
// Only inside a dialog: the footer also has an "Audio" (mute) button that must never be clicked here.
// Zoom's Settings window: sidebar General / Video / Audio / Statistics / About. The xpath finds the "Audio" entry through
// its siblings: the smallest block that holds all of them and exactly one "Audio" - the footer button is never inside it.
export const SETTINGS_SIDEBAR_AUDIO = 'xpath=//*[normalize-space(text())="Audio"][ancestor::*[count(.//*[normalize-space(text())="General" or normalize-space(text())="Video" or normalize-space(text())="Statistics" or normalize-space(text())="About"])>=3 and count(.//*[normalize-space(text())="Audio"])=1]]';
const AUDIO_TAB = [SETTINGS_SIDEBAR_AUDIO, '[role="tab"]:has-text("Audio")', '[role="tab"][aria-label*="audio" i]', '[role="dialog"] [role="tab"]:has-text("Audio")', '.zm-modal [role="tab"]:has-text("Audio")', '[role="dialog"] button:text-is("Audio")', '[role="dialog"] li:text-is("Audio")', '[role="dialog"] a:text-is("Audio")'];
// Newer web clients open a small audio panel first; the full Settings window is behind this button. Never a link that navigates away.
const ALL_SETTINGS = ['button:has-text("Open all settings")', '[role="button"]:not([href]):has-text("Open all settings")', 'a:not([href]):has-text("Open all settings")'];
const BROWSER_NS = { label: 'Background noise suppression', choose: 'Browser built-in noise suppression' };
// Zoom's "Microphone modes": Noise removal (default) / Personalized audio isolation / Original sound for musicians.
const ORIGINAL_SOUND = ['[role="dialog"] label:has-text("Original sound for musicians")', '[role="dialog"] [role="radio"]:has-text("Original sound")', '.zm-modal label:has-text("Original sound for musicians")', '[role="dialog"] :text-is("Original sound for musicians")'];

export class Zoom extends Platform {
  static id = 'zoom';
  static label = 'Zoom';
  static matches(u) {
    return /(^|\.)(zoom\.us|zoom\.com|zoomgov\.com)$/i.test(u.hostname);
  }

  static defaults = deepMerge(Platform.defaults, {
    nameInput: ['#input-for-name', 'input[placeholder*="name" i]'],
    joinButton: ['button.preview-join-button', 'button:has-text("Join")'],
    // "Join Audio by Computer" appears after joining; the audio can then be muted/unmuted by the footer button.
    audioJoin: ['button.join-audio-by-voip__join-btn', 'button:has-text("Join Audio by Computer")', 'button:has-text("Computer Audio")'],
    cookie: ['#onetrust-accept-btn-handler', '#wc_agree1', 'button:has-text("I Agree")', 'button:has-text("Accept Cookies")'],
    inMeeting: ['button.footer__leave-btn', 'button[aria-label="Leave"]', '#foot-bar button[aria-label*="Leave" i]', '.footer-button__button[aria-label*="Leave" i]'],
    lobby: ['text=/Please wait, the meeting host will let you in soon|waiting room|host will let you in/i'],
    ended: ['text=/This meeting has been ended by host|meeting has ended|You have been removed from this meeting/i'],
    leave: ['button.footer__leave-btn', 'button[aria-label="Leave"]'],
    // The footer button says "unmute my microphone" while muted and "mute my microphone" while live ("*=unmute" never matches the latter).
    unmute: ['button[aria-label="unmute my microphone"]', 'button.join-audio-container__btn[aria-label*="unmute" i]', 'button.footer-button__button[aria-label*="unmute" i]', 'button[aria-label="Unmute"]', 'button[aria-label*="unmute my" i]'],
    // The arrow next to the microphone button opens the audio menu ("Original Sound" lives there where the client has it).
    musicMode: {
      paths: [
        // Zoom Web App, as Zoom documents it: arrow next to Mute -> Audio settings -> Audio tab -> Audio Profile ->
        // Background noise suppression = "Browser built-in noise suppression". Zoom then stops its own noise removal
        // (which strips everything but voice) and leaves it to the browser, whose noise suppression MeetTunes keeps off.
        [AUDIO_CARET, SETTINGS_ITEM, AUDIO_TAB, BROWSER_NS],
        [AUDIO_CARET, SETTINGS_ITEM, ALL_SETTINGS, AUDIO_TAB, BROWSER_NS], // small audio panel -> Open all settings -> Audio
        [AUDIO_CARET, GENERIC_MUSIC_MODE], // "Turn on Original Sound" straight in the microphone menu
        [AUDIO_CARET, SETTINGS_ITEM, AUDIO_TAB, ORIGINAL_SOUND], // microphone menu -> Audio settings -> Microphone modes
        [AUDIO_CARET, SETTINGS_ITEM, ALL_SETTINGS, AUDIO_TAB, ORIGINAL_SOUND],
        [MORE_BUTTON, SETTINGS_ITEM, AUDIO_TAB, ORIGINAL_SOUND], // More -> Settings -> Audio -> Microphone modes
      ],
    },
    unmuteKey: 'Alt+A', // Zoom's own mute/unmute shortcut
    // Pre-join preview: join with the microphone ON (the preview remembers the last choice, often "muted").
    micOn: ['button#preview-audio-control-button[aria-label*="unmute" i]', 'button[aria-label="Unmute"]'],
    // Zoom asks to confirm after the footer "Leave" button.
    leaveConfirm: ['button.leave-meeting-options__btn:has-text("Leave")', 'button:has-text("Leave Meeting")', ...GENERIC_LEAVE_CONFIRM],
    chat: {
      open: ['button[aria-label*="open the chat panel" i]', 'button[aria-label="chat"]', '#foot-bar button[aria-label*="chat" i]', 'button:has-text("Chat")'],
      message: '.chat-item__chat-info, .chat-message__container',
      sender: '.chat-item__sender, .chat-message__sender',
      text: '.new-chat-message__text-box, .chat-message__text-box, .chat-message__text-content',
      time: '.chat-item__chat-info-header time, .chat-message__time',
      idAttr: 'id',
      input: ['.tiptap.ProseMirror', 'div[aria-label*="Type message" i]', 'textarea.chat-box__chat-textarea', '[contenteditable="true"][aria-label*="message" i]'],
      send: [],
    },
  });

  /** https://zoom.us/j/123456789?pwd=abc  ->  https://zoom.us/wc/123456789/join?pwd=abc (browser client) */
  normalizeUrl(url) {
    try {
      const u = new URL(url);
      const m = /\/(?:j|wc\/join|wc)\/(\d{8,12})/.exec(u.pathname);
      if (m) {
        const out = new URL(`${u.origin}/wc/${m[1]}/join`);
        for (const [k, v] of u.searchParams) out.searchParams.set(k, v);
        out.searchParams.set('fromPWA', '1');
        return out.href;
      }
    } catch {
      /* fall through */
    }
    return url;
  }
}
