// Zoom's small audio panel (controls taken from a real "Controls seen" notice) hides the full Settings window behind "Open all settings".
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createPlatform } from '../../src/meeting/platforms/index.js';

let browser;
before(async () => { browser = await chromium.launch(); });
after(async () => { await browser?.close(); });

const html = (options) => `<button id="audioOptionMenu">^</button><button onclick="window.footer=true">Audio</button>
<div id="menu" hidden><div role="menuitem" id="item">Audio settings</div></div>
<div id="panel" hidden><button>Back</button><button>Test Speaker</button><button>Test Mic</button>
  <label><input type="radio" checked>Noise removal (default) Recommended for most users.</label><button id="all">Open all settings</button></div>
<div id="full" hidden><ul><li>General</li><li>Video</li><li id="tab"><span>Audio</span></li><li>Statistics</li><li>About</li></ul><div id="audio" hidden>${options}</div></div>
<script>
const $ = (id) => document.getElementById(id);
$('audioOptionMenu').onclick = () => { $('menu').hidden = false; };
$('item').onclick = () => { $('menu').hidden = true; $('panel').hidden = false; };
$('all').onclick = () => { $('panel').hidden = true; $('full').hidden = false; };
$('tab').onclick = () => { $('audio').hidden = false; };
document.onkeydown = (e) => { if (e.key === 'Escape') for (const i of ['menu', 'panel', 'full', 'audio']) $(i).hidden = true; };
</script>`;
const run = async (options) => {
  const page = await browser.newPage();
  await page.setContent(html(options));
  const out = await createPlatform('https://us05web.zoom.us/j/12345678901').enableMusicMode(page);
  const picked = await page.evaluate(() => !!document.querySelector('#raw')?.checked);
  assert.equal(await page.evaluate(() => window.footer === true), false, 'the footer Audio (mute) button was not touched');
  await page.close();
  return { ...out, picked };
};

test('Zoom music mode goes through "Open all settings" to Browser built-in noise suppression', async () => {
  const r = await run('<span>Background noise suppression</span><label><input type="radio" name="n" checked>Zoom background noise removal</label><label><input type="radio" name="n" id="raw">Browser built-in noise suppression</label>');
  assert.equal(r.result, 'switched on');
  assert.equal(r.picked, true);
});

test('Zoom music mode reports the full settings window when the option is not there either', async () => {
  const r = await run('<label><input type="radio" checked>Only voice mode</label>');
  assert.equal(r.result, 'not found');
  assert.ok(r.seen.includes('Only voice mode'), r.seen.join(' | '));
});
