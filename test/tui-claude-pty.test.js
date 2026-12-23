const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { setImmediate: tick, setTimeout: delay } = require('node:timers/promises');
const { connect } = require('../client/connection');
const { until } = require('./claude-setup');
const { ANSWERABLE_MS, openShell, press, question } = require('./tui-shell');

const isWindows = process.platform === 'win32';
const KEY_COUNT = 40;
const MAX_ROUNDS = 10;
const LIMIT_MS = 60;
// None of these is in a sequence, so they are in the output only as the echo.
const letters = 'äöüéàèçñ';

// The terminal UI in a pseudo terminal, with the session open in the right pane.
async function openClaude(t) {
  const shell = await openShell(t);
  await shell.startTui();
  shell.proc.write('\r');
  await until(() => shell.screen().includes('fake claude bereit'));
  const received = () => shell.claudeLog('keys').map(({ data }) => data).join('');
  return { ...shell, received };
}

async function timeUntilShown({ proc, output }, char) {
  const before = output().length;
  const startedAt = performance.now();
  proc.write(char);
  while (!output().includes(char, before)) {
    assert.ok(performance.now() - startedAt < 60000, `no echo of ${char}`);
    await tick();
  }
  return performance.now() - startedAt;
}

describe('claude in the terminal UI', { concurrency: true }, () => {
  test('keys get to claude through all terminals, and their echo is there soon', async (t) => {
    const claude = await openClaude(t);
    claude.proc.write('keys\r');
    await until(() => claude.claudeLog('input').length === 1);

    let typed = '';
    let percentile95 = Infinity;
    // Other programs can keep the processors busy for a while and delay any key. A delay of ours is there in each round.
    // Alone the first round is enough.
    const times = Array(KEY_COUNT).fill(Infinity);
    for (let round = 0; round < MAX_ROUNDS && percentile95 >= LIMIT_MS; round++) {
      for (let i = 0; i < KEY_COUNT; i++) {
        const char = letters[i % letters.length];
        typed = (typed + char).slice(-20);
        times[i] = Math.min(times[i], await timeUntilShown(claude, char));
        // Not always at the same moment after the last drawing.
        await delay(i % 20);
      }
      const sorted = times.toSorted((a, b) => a - b);
      percentile95 = sorted[Math.floor(KEY_COUNT * 0.95)];
      t.diagnostic(`key to screen: ${sorted[KEY_COUNT / 2].toFixed(1)} ms, 95 % within ${percentile95.toFixed(1)} ms`);
    }
    assert.ok(percentile95 < LIMIT_MS, `${percentile95} ms`);
    await until(() => claude.screen().replace(/[│\s]/g, '').includes(typed));

    const shiftEnter = isWindows ? press(13, 28, '\r', 16) : '\x1b[13;2u';
    const before = claude.received().length;
    claude.proc.write(`@#{}^äöü\x03\x1b[A\x1b[15~${shiftEnter}\r\x7f\x1bOQ`);
    await until(() => claude.screen().includes('F2 zurück zu Claude'));
    claude.proc.write('\x1bOQ\x1bOS');
    await until(() => claude.screen().includes('F4 zurück'));
    claude.proc.write('\x1bOSende');
    await until(() => claude.received().endsWith('ende'));
    assert.equal(claude.received().slice(before), '@#{}^äöü\x03\x1b[A\x1b[15~\n\r\x7fende');
  });

  test('the mouse gets to claude through all terminals, and copies get out of it', async (t) => {
    const claude = await openClaude(t);
    const { proc, screen, output } = claude;
    const copies = () => [...output().matchAll(/\x1b\]52;c;([^\x07\x1b]*)/g)].map(([, text]) => Buffer.from(text, 'base64').toString());
    // The first cell of claude is the one in column 38 and row 2.
    const row = screen().split('\n').findIndex((line) => line.includes('fake claude bereit')) + 1;
    proc.write(`\x1b[<0;38;${row}M\x1b[<32;45;${row}M\x1b[<32;48;${row}M\x1b[<0;48;${row}m`);
    await until(() => copies().length === 1);
    assert.deepEqual(copies(), ['fake claude']);
    await until(() => screen().includes('Markierung kopiert'));

    const text = Buffer.from('von claude').toString('base64');
    proc.write(`print ${JSON.stringify(`\x1b]52;c;?\x07\x1b]52;c;${text}\x1b\\\x1b[?1003h\x1b[?1006h`)}\r`);
    await until(() => copies().length === 2);
    assert.equal(copies()[1], 'von claude');
    await until(() => output().includes('\x1b[?1003h'));
    proc.write('keys\r');
    await until(() => claude.claudeLog('input').length === 2);
    proc.write('\x1b[<35;40;5M\x1b[<0;38;2M\x1b[<32;39;3M\x1b[<32;5;3M\x1b[<0;5;60m\x1b[<0;5;8M\x1b[<0;60;8m\x1b[<64;40;5Mende');
    await until(() => claude.received().endsWith('ende'));
    const expected = '\x1b[<35;3;4M\x1b[<0;1;1M\x1b[<32;2;2M\x1b[<32;1;2M\x1b[<0;1;27m\x1b[<64;3;4M';
    assert.ok(claude.received().replaceAll('\x1b[I', '').replaceAll('\x1b[O', '').startsWith(expected), JSON.stringify(claude.received()));
  });

  test('taking over from the window in the middle of an answer loses nothing', async (t) => {
    const shell = await openShell(t);
    // The backend may not have noticed yet that the connection before has gone.
    const gui = await connect({ kind: 'gui', dataDir: shell.dataDir, takeOver: true });
    await gui.call('attach', { id: shell.id, cols: 150, rows: 45 });
    let hasBegun = false;
    gui.on('pty-data', ({ data }) => (hasBegun ||= data.includes('Zeile')));
    await gui.call('write', { id: shell.id, data: 'count 60000\r' });
    await shell.startTui(question);
    await until(() => hasBegun);
    await delay(ANSWERABLE_MS);
    shell.proc.write('j');
    await until(() => shell.screen().includes('─ Eins ─'));
    await delay(700);
    shell.proc.write('\r');
    await until(() => shell.screen().includes('gezählt'));
    const numbers = [...shell.screen().matchAll(/Zeile (\d+)/g)].map(([, number]) => Number(number));
    assert.equal(numbers.at(-1), 59999);
    assert.equal(numbers.length, 26);
    numbers.forEach((number, index) => assert.equal(number, 60000 - numbers.length + index));
  });
});
