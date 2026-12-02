import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CommandCounter } from '../../src/meeting/cmdPoll.js';

test('history at baseline is not replayed; new lines are reported once', () => {
  const c = new CommandCounter();
  c.baseline(['#old', '#old', '#help']);
  assert.deepEqual(c.fresh(['#old', '#old', '#help']), []);
  assert.deepEqual(c.fresh(['#old', '#old', '#help', '#play x']), ['#play x']);
  assert.deepEqual(c.fresh(['#old', '#old', '#help', '#play x']), [], 'same screen, nothing new');
});

test('the same command typed twice is reported twice', () => {
  const c = new CommandCounter();
  c.baseline([]);
  assert.deepEqual(c.fresh(['#next']), ['#next']);
  assert.deepEqual(c.fresh(['#next', '#next']), ['#next']);
});

test('a virtualised list that drops and re-shows old lines does not replay them', () => {
  const c = new CommandCounter();
  c.baseline([]);
  assert.deepEqual(c.fresh(['#next']), ['#next']);
  assert.deepEqual(c.fresh([]), [], 'scrolled out of the DOM');
  assert.deepEqual(c.fresh(['#next']), [], 'scrolled back in: still the same old command');
});

test('observer report first, poll second: delivered once', () => {
  const c = new CommandCounter();
  c.baseline([]);
  assert.equal(c.acceptFromObserver('#pause', 1000), true);
  assert.deepEqual(c.fresh(['#pause'], 2500), []);
});

test('poll first, observer second (within the window): the observer duplicate is dropped', () => {
  const c = new CommandCounter();
  c.baseline([]);
  assert.deepEqual(c.fresh(['#pause'], 1000), ['#pause']);
  assert.equal(c.acceptFromObserver('#pause', 1400), false);
  assert.deepEqual(c.fresh(['#pause'], 2500), [], 'and the poller does not report it again either');
});

test('a genuine second identical command right after a poll report is not lost', () => {
  const c = new CommandCounter();
  c.baseline([]);
  assert.deepEqual(c.fresh(['#next'], 1000), ['#next']);
  assert.equal(c.acceptFromObserver('#next', 1200), false); // looks like a duplicate, so the observer's copy is dropped...
  assert.deepEqual(c.fresh(['#next', '#next'], 2500), ['#next'], '...but the next poll sees two occurrences and delivers the second');
});

test('an observer report long after a poll report is a new occurrence', () => {
  const c = new CommandCounter({ dupWindowMs: 3000 });
  c.baseline([]);
  c.fresh(['#next'], 1000);
  assert.equal(c.acceptFromObserver('#next', 9000), true);
});
