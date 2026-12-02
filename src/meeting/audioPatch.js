/**
 * Page script (runs in every frame before the meeting client starts) that makes the bot's microphone sound like music
 * instead of a phone call, whatever meeting product is used:
 *
 *  1. getUserMedia()/applyConstraints(): echo cancellation, noise suppression, auto gain and voice isolation OFF,
 *     stereo, 48 kHz - the browser's voice processing would otherwise squash music.
 *  2. WebRTC clients (Meet, Teams, Webex, Slack huddles): the Opus codec is asked for stereo at a high bitrate with
 *     discontinuous transmission off (DTX would cut quiet passages), by rewriting the SDP the client creates.
 *
 * Zoom's web client does its own audio processing outside WebRTC; for that (and other apps' own "original sound"
 * switches) see Platform.enableMusicMode.
 */
export const audioPatchScript = ({ musicMode = true } = {}) => `(() => {
  const raw = {
    echoCancellation: false, noiseSuppression: false, autoGainControl: false, voiceIsolation: false,
    channelCount: 2, sampleRate: 48000, sampleSize: 16,
    googEchoCancellation: false, googAutoGainControl: false, googAutoGainControl2: false, googNoiseSuppression: false,
    googHighpassFilter: false, googTypingNoiseDetection: false,
  };
  const patch = (c) => (c && c.audio ? { ...c, audio: c.audio === true ? { ...raw } : { ...c.audio, ...raw } } : c);
  const md = navigator.mediaDevices;
  if (md && md.getUserMedia) {
    const orig = md.getUserMedia.bind(md);
    md.getUserMedia = (c) => orig(patch(c));
  }
  const origApply = MediaStreamTrack.prototype.applyConstraints;
  MediaStreamTrack.prototype.applyConstraints = function (c) {
    return origApply.call(this, this.kind === 'audio' && c ? { ...c, ...raw } : c);
  };
  if (!${JSON.stringify(!!musicMode)}) return;

  const OPUS = { stereo: '1', 'sprop-stereo': '1', maxaveragebitrate: '256000', maxplaybackrate: '48000', usedtx: '0' };
  const mergeParams = (str) => {
    const map = new Map();
    for (const kv of String(str || '').split(';')) {
      const i = kv.indexOf('=');
      if (kv.trim()) map.set(i < 0 ? kv.trim() : kv.slice(0, i).trim(), i < 0 ? '' : kv.slice(i + 1).trim());
    }
    for (const [k, v] of Object.entries(OPUS)) map.set(k, v);
    return [...map].map(([k, v]) => (v === '' ? k : k + '=' + v)).join(';');
  };
  const munge = (sdp) => {
    if (typeof sdp !== 'string') return sdp;
    const eol = sdp.indexOf('\\r\\n') >= 0 ? '\\r\\n' : '\\n';
    const lines = sdp.split(eol);
    const pts = [];
    for (const l of lines) { const m = /^a=rtpmap:(\\d+) opus\\/48000\\/2/i.exec(l); if (m) pts.push(m[1]); }
    if (!pts.length) return sdp;
    const hasFmtp = new Set(lines.map((l) => /^a=fmtp:(\\d+) /.exec(l)).filter(Boolean).map((m) => m[1]));
    const out = [];
    for (const l of lines) {
      const f = /^a=fmtp:(\\d+) (.*)$/.exec(l);
      if (f && pts.includes(f[1])) { out.push('a=fmtp:' + f[1] + ' ' + mergeParams(f[2])); continue; }
      out.push(l);
      const r = /^a=rtpmap:(\\d+) opus\\/48000\\/2/i.exec(l);
      if (r && !hasFmtp.has(r[1])) out.push('a=fmtp:' + r[1] + ' ' + mergeParams(''));
    }
    return out.join(eol);
  };
  const P = window.RTCPeerConnection;
  if (P && P.prototype) {
    for (const name of ['createOffer', 'createAnswer']) {
      const orig = P.prototype[name];
      if (!orig) continue;
      P.prototype[name] = async function (...a) {
        const d = await orig.apply(this, a);
        try { if (d && d.sdp) return { type: d.type, sdp: munge(d.sdp) }; } catch (e) { /* keep the original */ }
        return d;
      };
    }
    const origSLD = P.prototype.setLocalDescription;
    if (origSLD) {
      P.prototype.setLocalDescription = function (desc, ...rest) {
        try { if (desc && typeof desc.sdp === 'string') desc = { type: desc.type, sdp: munge(desc.sdp) }; } catch (e) { /* keep the original */ }
        return origSLD.call(this, desc, ...rest);
      };
    }
  }
})();`;
