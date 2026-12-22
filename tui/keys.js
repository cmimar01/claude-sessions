const { StringDecoder } = require('string_decoder');
const { describeCharacter, describeSequence, describeWindowsKey, typedCharacter } = require('./key-codes');

const PASTE_START = '\x1b[200~';
const PASTE_END = '\x1b[201~';

const windowsRecord = /\x1b\[(\d*);(\d*);(\d*);(\d*);(\d*);(\d*)_/g;
const incompleteWindowsRecord = /\x1b(\[[\d;]*)?$/;

const text = /[^\0-\x1f\x7f]+/y;
const control = /[\0-\x1a\x1c-\x1f\x7f]/y;
const sequence = /\x1b(?:\[\[[A-E]|\[[0-?]*[ -/]*[@-Z\\-~]|O[A-HP-S])/y;
const incomplete = /\x1b(?:O|\[\[?|\[[0-?]+[ -/]*|[\ud800-\udbff])?$/y;
const brokenSequence = /\x1b\[[0-?]+[ -/]*/y;
const altCharacter = /\x1b[^\x1b]/uy;
// What a person can type so far too: Esc, or Alt with O or [. Everything longer is waited for without a limit.
const typeable = /^\x1b[O[]?$/;

function matchAt(pattern, value, at) {
  pattern.lastIndex = at;
  return pattern.exec(value)?.[0];
}

const isHighSurrogate = (char) => char >= '\ud800' && char <= '\udbff';

// The length of the end of `value` with which `searched` can begin.
function overlap(value, searched) {
  for (let length = Math.min(value.length, searched.length - 1); length > 0; length--) {
    if (searched.startsWith(value.slice(-length))) return length;
  }
  return 0;
}

// Longer than the longest delay before Windows repeats a held key. A key whose end got lost is then a new one.
const HELD_MS = 1200;

// The console makes records of pasted characters too, but a control character has no key there and so no scan code.
const isPressedCtrlC = ([vk, scan, code, isDown]) => vk === 67 && scan !== 0 && code === 3 && isDown === 1;

// Null for the buttons that nobody has asked for.
function describeMouse(raw) {
  const [, code, column, row, final] = raw.match(/^\x1b\[<(\d+);(\d+);(\d+)([Mm])$/) ?? [];
  if (!code) return null;
  const bits = Number(code);
  const button = bits & 3;
  const place = {
    x: Number(column) - 1,
    y: Number(row) - 1,
    ctrl: (bits & 16) !== 0,
    alt: (bits & 8) !== 0,
    shift: (bits & 4) !== 0,
  };
  const event = (action, pressed) => ({ type: 'mouse', action, button: pressed, ...place });
  if (bits >= 128) return null;
  if (bits & 64) return button < 2 ? event(button ? 'wheel-down' : 'wheel-up', null) : null;
  if (button === 3) return bits & 32 && final === 'M' ? event('move', null) : null;
  if (final === 'm') return event('up', button);
  return event(bits & 32 ? 'drag' : 'down', button);
}

// Turns what the terminal sends, cut anywhere, into events:
// - `key` { name, ctrl, alt, shift, raw }: names as in key-codes.js, letters in lower case
// - `text` { text, raw }: everything typed that came together, so it can be several characters
// - `paste` { text }, `focus` { focused }
// - `mouse` { action, button, x, y, ctrl, alt, shift }: button 0 left, 1 middle, 2 right, null for the wheel
//   and for `move`, which only comes if the terminal was asked for it
// `isRepeat` is true for a text or key that comes from a key held down, as far as the terminal tells.
// `raw` is what a terminal without extensions would have sent. `hasWin32Input` says that the terminal was asked for the
// key mode of Windows. Then also pasted text can come as records.
// A paste whose end is lost would swallow every key from then on. In that key mode Ctrl+C ends and drops it, as there it
// is told apart from pasted text. Elsewhere it ends after `pasteMs` without input and counts as complete.
function createKeyReader({ onInput, escapeMs = 50, pasteMs = 3000, hasWin32Input = false }) {
  const decoder = new StringDecoder('utf8');
  // Input that may still become a record, and characters that may still become a sequence.
  let undecoded = '';
  let characters = '';
  let paste = null;
  let timer = null;
  let pasteTimer = null;

  // The keys that are down, by their number, with the time of their last record.
  const heldSince = new Map();
  let isRepeat = false;

  const emit = (event) => onInput(isRepeat ? { ...event, isRepeat } : event);
  const emitKey = (key) => key && emit({ type: 'key', ...key });

  // Characters without a key of their own have the number 0.
  function noteHeld([vk, , , isDown]) {
    const isHeld = isDown === 1 && Date.now() - heldSince.get(vk) < HELD_MS;
    if (isDown === 1 && vk !== 0) heldSince.set(vk, Date.now());
    else heldSince.delete(vk);
    return isHeld;
  }

  function readPaste(value) {
    const all = paste.rest + value;
    const end = all.indexOf(PASTE_END);
    if (end === -1) {
      const kept = overlap(all, PASTE_END);
      paste.parts.push(all.slice(0, all.length - kept));
      paste.rest = all.slice(all.length - kept);
      return;
    }
    const pasted = paste.parts.join('') + all.slice(0, end);
    paste = null;
    onInput({ type: 'paste', text: pasted });
    readCharacters(all.slice(end + PASTE_END.length));
  }

  function handleSequence(raw) {
    if (raw === PASTE_START) paste = { parts: [], rest: '' };
    else if (raw === '\x1b[I' || raw === '\x1b[O') onInput({ type: 'focus', focused: raw === '\x1b[I' });
    else if (raw.startsWith('\x1b[<')) {
      const event = describeMouse(raw);
      if (event) onInput(event);
    } else if (raw !== PASTE_END) emitKey(describeSequence(raw));
  }

  // Handles what begins at `at` and returns its length, or 0 if more has to come.
  function readNext(value, at) {
    const typed = matchAt(text, value, at);
    if (typed) {
      const isCut = at + typed.length === value.length && isHighSurrogate(typed.at(-1));
      const whole = isCut ? typed.slice(0, -1) : typed;
      if (whole) emit({ type: 'text', text: whole, raw: whole });
      return whole.length;
    }
    const pressed = matchAt(control, value, at);
    if (pressed) {
      emitKey(describeCharacter(pressed));
      return 1;
    }
    const complete = matchAt(sequence, value, at);
    if (complete) {
      handleSequence(complete);
      return complete.length;
    }
    if (matchAt(incomplete, value, at)) return 0;
    const broken = matchAt(brokenSequence, value, at);
    if (broken) return broken.length;
    const withAlt = matchAt(altCharacter, value, at);
    if (withAlt) emitKey({ ...describeCharacter(withAlt.slice(1)), alt: true, raw: withAlt });
    else emitKey(describeCharacter('\x1b'));
    return withAlt?.length ?? 1;
  }

  function readCharacters(value) {
    if (paste) {
      readPaste(value);
      return;
    }
    const all = characters + value;
    characters = '';
    let at = 0;
    while (at < all.length && !paste) {
      const length = readNext(all, at);
      if (length === 0) break;
      at += length;
    }
    if (paste) readPaste(all.slice(at));
    else characters = all.slice(at);
  }

  function readRecord([record, ...fields]) {
    if (paste && !hasWin32Input) {
      readPaste(record);
      return;
    }
    const numbers = fields.map(Number);
    // The number of times is empty or 1, except for a key that is held down.
    const times = numbers[5] || 1;
    if (paste && !isPressedCtrlC(numbers)) {
      readPaste(typedCharacter(numbers).repeat(times));
      return;
    }
    paste = null;
    const isHeld = noteHeld(numbers);
    const pressed = describeWindowsKey(numbers);
    if (!pressed) return;
    if (!pressed.chars) readTypeable();
    isRepeat = isHeld;
    if (pressed.chars) readCharacters(pressed.chars.repeat(times));
    else for (let i = 0; i < times; i++) emitKey(pressed.key);
    isRepeat = false;
  }

  // Nothing more has come for a while, so it was typed.
  function readTypeable() {
    if (!typeable.test(characters)) return;
    const [, char] = characters;
    characters = '';
    if (char) emitKey({ ...describeCharacter(char), alt: true, raw: `\x1b${char}` });
    else emitKey(describeCharacter('\x1b'));
  }

  function flush() {
    timer = null;
    if (typeable.test(undecoded)) {
      const value = undecoded;
      undecoded = '';
      readCharacters(value);
    }
    readTypeable();
  }

  // What is left over can only be a part of the lost end.
  function endPaste() {
    const pasted = paste.parts.join('');
    paste = null;
    undecoded = '';
    onInput({ type: 'paste', text: pasted });
  }

  function write(chunk) {
    clearTimeout(timer);
    clearTimeout(pasteTimer);
    const all = undecoded + (typeof chunk === 'string' ? chunk : decoder.write(chunk));
    const rest = all.match(incompleteWindowsRecord)?.index ?? all.length;
    const complete = all.slice(0, rest);
    undecoded = all.slice(rest);
    let at = 0;
    for (const match of complete.matchAll(windowsRecord)) {
      if (match.index > at) readCharacters(complete.slice(at, match.index));
      readRecord(match);
      at = match.index + match[0].length;
    }
    if (at < complete.length) readCharacters(complete.slice(at));
    timer = undecoded || characters ? setTimeout(flush, escapeMs) : null;
    if (paste && !hasWin32Input) pasteTimer = setTimeout(endPaste, pasteMs);
  }

  // The input has ended. A paste that is not complete is dropped.
  function end() {
    clearTimeout(timer);
    clearTimeout(pasteTimer);
    flush();
  }

  return { write, end };
}

module.exports = { createKeyReader };
