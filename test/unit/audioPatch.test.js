import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { audioPatchScript } from '../../src/meeting/audioPatch.js';

let browser;
let skip = false;
before(async () => {
  try {
    browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
  } catch (e) {
    skip = `no chromium: ${e.message.split('\n')[0]}`;
  }
});
after(() => browser?.close());

async function pageWith(opts) {
  const page = await browser.newPage();
  await page.addInitScript(audioPatchScript(opts));
  await page.route('http://localhost/**', (r) => r.fulfill({ contentType: 'text/html', body: '<body>x</body>' })); // localhost = secure context (getUserMedia)
  await page.goto('http://localhost/');
  return page;
}
const offerSdp = (page) => page.evaluate(async () => {
  const pc = new RTCPeerConnection();
  pc.addTransceiver('audio');
  return (await pc.createOffer()).sdp;
});
const opusFmtp = (sdp) => {
  const pt = /^a=rtpmap:(\d+) opus\/48000\/2/im.exec(sdp)[1];
  return new RegExp(`^a=fmtp:${pt} (.*)$`, 'im').exec(sdp)[1];
};

test('music mode: the Opus offer is stereo, high bitrate, no DTX (and keeps the codec\'s own settings)', { skip }, async () => {
  const page = await pageWith({ musicMode: true });
  const fmtp = opusFmtp(await offerSdp(page));
  for (const kv of ['stereo=1', 'sprop-stereo=1', 'maxaveragebitrate=256000', 'usedtx=0', 'maxplaybackrate=48000']) assert.ok(fmtp.split(';').includes(kv), `${kv} in ${fmtp}`);
  assert.ok(/useinbandfec=1/.test(fmtp), 'existing parameters survive: ' + fmtp);
  // the SDP is still a valid offer the browser accepts
  await page.evaluate(async () => { const pc = new RTCPeerConnection(); pc.addTransceiver('audio'); await pc.setLocalDescription(await pc.createOffer()); });
  await page.close();
});

test('music mode off: the SDP is left alone', { skip }, async () => {
  const page = await pageWith({ musicMode: false });
  assert.ok(!/stereo=1/.test(opusFmtp(await offerSdp(page))));
  await page.close();
});

test('setLocalDescription with an offer whose Opus settings were stripped gets them back', { skip }, async () => {
  const page = await pageWith({ musicMode: true });
  const applied = await page.evaluate(async () => {
    const pc = new RTCPeerConnection();
    pc.addTransceiver('audio');
    const o = await pc.createOffer();
    const stripped = o.sdp.replace(/stereo=1;?|sprop-stereo=1;?|maxaveragebitrate=\d+;?|usedtx=0;?|maxplaybackrate=\d+;?/g, '');
    if (/stereo=1/.test(stripped)) return { error: 'test setup: still stereo' };
    await pc.setLocalDescription({ type: 'offer', sdp: stripped });
    return { sdp: pc.localDescription.sdp };
  });
  assert.ok(applied.sdp, JSON.stringify(applied));
  assert.ok(/stereo=1/.test(applied.sdp) && /usedtx=0/.test(applied.sdp), 'the description the browser holds has the music settings');
  await page.close();
});

test('the microphone is requested raw: echo cancellation / noise suppression / AGC are off even if the client asks for them', { skip }, async () => {
  const page = await pageWith({ musicMode: true });
  const s = await page.evaluate(async () => {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    const t = stream.getAudioTracks()[0];
    await t.applyConstraints({ echoCancellation: true, noiseSuppression: true }); // the client tries again later
    return t.getSettings();
  });
  assert.equal(s.echoCancellation, false);
  assert.equal(s.noiseSuppression, false);
  assert.equal(s.autoGainControl, false);
  await page.close();
});
