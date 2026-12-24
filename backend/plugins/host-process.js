// Runs one plugin in a process of its own, started by process.js with the folder of the plugin.
const path = require('path');
const { createCaller } = require('./caller');

// Without the backend nobody needs it any more.
process.on('disconnect', () => process.exit(0));

const [, , dir] = process.argv;

function load(file) {
  const loaded = require(path.join(dir, file));
  const exported = loaded.default ?? loaded;
  if (typeof exported !== 'function') throw new TypeError(`${file} muss eine Funktion exportieren.`);
  return exported;
}

const app = {
  refresh: () => process.connected && process.send({ event: 'refresh' }),
  log: (text) => console.log(text),
};

const createBackend = load('backend.js');
const view = load('view.js');
const calls = Promise.resolve(createBackend({ app })).then((backend) => {
  if (typeof backend?.load !== 'function') throw new TypeError('backend.js muss ein Objekt mit load() liefern.');
  return createCaller({ backend, view });
});
// It then ends the process, also without a call.
calls.catch((error) => setImmediate(() => { throw error; }));

process.on('message', async ({ id, method, params }) => {
  let answer;
  try {
    const caller = await calls;
    answer = { id, result: (await caller[method](params)) ?? null };
  } catch (error) {
    if (error?.stack) console.error(error.stack);
    answer = { id, error: String(error?.message ?? error) };
  }
  if (process.connected) process.send(answer);
});
