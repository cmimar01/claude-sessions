const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createRepeater, createSingleRun } = require('../backend/background');
const { until } = require('./claude-setup');

// Calls of the returned function stay open until they are ended from outside.
function openRuns() {
  const runs = [];
  const run = () => {
    const promise = Promise.withResolvers();
    runs.push(promise);
    return promise.promise;
  };
  return { runs, run };
}

test('a repeater goes on after errors and stops', async (t) => {
  const errors = [];
  let runs = 0;
  const run = () => {
    runs++;
    if (runs === 1) throw new Error('sofort');
    return Promise.reject(new Error('später'));
  };
  const { stop } = createRepeater({ run, intervalMs: 1, onError: (error) => errors.push(error.message) });
  t.after(stop);
  await until(() => errors.length >= 3);
  assert.deepEqual(errors.slice(0, 3), ['sofort', 'später', 'später']);
  stop();
  const runsAtStop = runs;
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(runs, runsAtStop);
});

test('a repeater does not start again while it is still running', async (t) => {
  const { runs, run } = openRuns();
  const { stop } = createRepeater({ run, intervalMs: 1, onError: assert.fail });
  t.after(stop);
  await until(() => runs.length);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(runs.length, 1);
  runs[0].resolve();
  await until(() => runs.length === 2);
});

test('a run learns that the repeater was stopped meanwhile', async () => {
  const { runs, run } = openRuns();
  let signal;
  const { runNow, stop } = createRepeater({
    run: (options) => {
      ({ signal } = options);
      return run();
    },
    intervalMs: 60000,
    onError: assert.fail,
  });
  const done = runNow();
  assert.equal(signal.aborted, false);
  stop();
  assert.equal(signal.aborted, true);
  runs[0].resolve();
  await done;
});

test('a single run is followed by one more for all who asked meanwhile, also after an error', async () => {
  const { runs, run } = openRuns();
  const request = createSingleRun(run);
  const first = request();
  const others = [request(), request()];
  assert.equal(runs.length, 1);
  runs[0].reject(new Error('kaputt'));
  await assert.rejects(first, /kaputt/);
  await until(() => runs.length === 2);
  runs[1].resolve('Ergebnis');
  assert.deepEqual(await Promise.all(others), ['Ergebnis', 'Ergebnis']);
  assert.equal(runs.length, 2);
});
