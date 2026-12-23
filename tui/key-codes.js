// What a key is called and what a terminal without extensions sends for it. A key is { name, ctrl, alt, shift, raw }.

const ESC = '\x1b';

const finalNames = {
  A: 'up', B: 'down', C: 'right', D: 'left', E: 'begin', F: 'end', H: 'home', P: 'f1', Q: 'f2', R: 'f3', S: 'f4',
};
const numberNames = {
  1: 'home', 2: 'insert', 3: 'delete', 4: 'end', 5: 'pageup', 6: 'pagedown', 7: 'home', 8: 'end',
  11: 'f1', 12: 'f2', 13: 'f3', 14: 'f4', 15: 'f5', 17: 'f6', 18: 'f7', 19: 'f8', 20: 'f9', 21: 'f10', 23: 'f11', 24: 'f12',
  25: 'f13', 26: 'f14', 28: 'f15', 29: 'f16', 31: 'f17', 32: 'f18', 33: 'f19', 34: 'f20',
};
// Without the escape character and modifiers.
const functionKeys = [
  'OP', 'OQ', 'OR', 'OS', '[15~', '[17~', '[18~', '[19~', '[20~', '[21~', '[23~', '[24~',
  '[25~', '[26~', '[28~', '[29~', '[31~', '[32~', '[33~', '[34~',
];

// The characters whose code Ctrl changes, besides letters. Digits stand for the control characters without a letter.
const controlCodes = {
  ' ': 0, '@': 0, 2: 0, '[': 27, 3: 27, '\\': 28, 4: 28, ']': 29, 5: 29, '^': 30, '~': 30, 6: 30, _: 31, '/': 31, 7: 31,
  '?': 127, 8: 127,
};

function controlCharacter(char) {
  if (/^[a-z]$/i.test(char)) return String.fromCharCode(char.charCodeAt(0) & 31);
  return char in controlCodes ? String.fromCharCode(controlCodes[char]) : char;
}

function describeControl(raw) {
  const key = (name, ctrl) => ({ name, ctrl, alt: false, shift: false, raw });
  if (raw === '\r') return key('enter', false);
  // Windows Terminal sends it for Ctrl+Enter.
  if (raw === '\n') return key('enter', true);
  if (raw === '\t') return key('tab', false);
  if (raw === ESC) return key('escape', false);
  if (raw === '\x7f') return key('backspace', false);
  if (raw === '\b') return key('backspace', true);
  if (raw === '\0') return key('space', true);
  return key(String.fromCharCode(raw.charCodeAt(0) + 64).toLowerCase(), true);
}

function describeCharacter(char) {
  if (/^[\0-\x1f\x7f]$/.test(char)) return describeControl(char);
  const name = char.toLowerCase();
  return { name, ctrl: false, alt: false, shift: name !== char, raw: char };
}

// The modifiers of a sequence are 1 more than the sum of 1 for Shift, 2 for Alt, 4 for Ctrl and more for other keys.
function modifiersOf(parameter) {
  const bits = Number.parseInt(parameter || 1, 10) - 1;
  return { ctrl: (bits & 4) !== 0, alt: (bits & 2) !== 0, shift: (bits & 1) !== 0 };
}

function withModifiers(sequence, { ctrl, alt, shift }) {
  const parameter = 1 + (shift ? 1 : 0) + (alt ? 2 : 0) + (ctrl ? 4 : 0);
  if (parameter === 1) return ESC + sequence;
  const [, number, final] = sequence.match(/(\d*)(.)$/);
  return `${ESC}[${number || 1};${parameter}${final}`;
}

function encodeCharacter(char, { ctrl, alt, shift }) {
  const prefix = alt ? ESC : '';
  if (char === '\t') return prefix + (shift ? `${ESC}[Z` : char);
  if (char === '\x7f') return prefix + (ctrl ? '\b' : char);
  return prefix + (ctrl ? controlCharacter(char) : char);
}

const unknownKey = (raw) => ({ name: 'unknown', ctrl: false, alt: false, shift: false, raw });

function namedKey(sequence, name, modifiers) {
  return { name, ...modifiers, raw: withModifiers(sequence, modifiers) };
}

const kittySpecialKeys = { 9: 'tab', 13: 'enter', 27: 'escape', 32: 'space', 127: 'backspace' };
// From code 57399 on: the keypad. Those with one character type it, the others are sequences.
const kittyKeypad = [
  ...'0123456789./*-+\r=,',
  '[D', '[C', '[A', '[B', '[5~', '[6~', '[H', '[F', '[2~', '[3~', '[E',
];

// `CSI code:shifted ; modifiers u` of the Kitty keyboard protocol. Null for keys that a terminal without it ignores.
function describeKitty(codes, parameter) {
  const [code, shifted] = codes.split(':').map(Number);
  const modifiers = modifiersOf(parameter);
  if (code >= 57376 && code < 57376 + 8) {
    const number = code - 57376 + 13;
    return namedKey(functionKeys[number - 1], `f${number}`, modifiers);
  }
  const keypad = kittyKeypad[code - 57399];
  if (keypad?.length > 1) return namedKey(keypad, describeSequence(ESC + keypad).name, modifiers);
  const isPrivate = code >= 0xe000 && code <= 0xf8ff;
  if ((isPrivate && !keypad) || !(code <= 0x10ffff)) return null;

  const char = keypad ?? String.fromCodePoint(code);
  const typed = modifiers.shift && !modifiers.ctrl ? shiftedCharacter(char, shifted) : char;
  const name = kittySpecialKeys[char.charCodeAt(0)] ?? char;
  return { name, ...modifiers, raw: encodeCharacter(typed, modifiers) };
}

function shiftedCharacter(char, shifted) {
  return shifted ? String.fromCodePoint(shifted) : char.toUpperCase();
}

// A complete sequence that begins with ESC [ or ESC O. Null if it is no key but an answer of the terminal.
function describeSequence(raw) {
  const [, kittyCodes, kittyModifiers] = raw.match(/^\x1b\[(\d[\d:]*)(?:;([\d:]*))?(?:;[\d:]*)?u$/) ?? [];
  if (kittyCodes) return describeKitty(kittyCodes, kittyModifiers);
  if (raw === `${ESC}[Z`) return { name: 'tab', ctrl: false, alt: false, shift: true, raw };
  const [, linuxConsole] = raw.match(/^\x1b\[\[([A-E])$/) ?? [];
  if (linuxConsole) return { ...unknownKey(raw), name: `f${linuxConsole.charCodeAt(0) - 64}` };

  const [, start, number, parameter, final] = raw.match(/^\x1b([[O])(\d*)(?:;([\d:]+))?([A-Z~])$/) ?? [];
  const isKnown = final === '~' || number === '' || number === '1';
  const name = isKnown ? (final === '~' ? numberNames[number] : finalNames[final]) : undefined;
  if (!name) return /^\x1b\[[<=>?]|[Rcntuy]$/.test(raw) ? null : unknownKey(raw);
  const modifiers = modifiersOf(parameter);
  // Only the Kitty protocol sends a lock key as modifier, or F1 to F4 as ESC [ without a number.
  const hasLock = Number.parseInt(parameter || 1, 10) > 8;
  const isKittyForm = start === '[' && !number && /[PQRS]/.test(final);
  if (!hasLock && !isKittyForm) return { name, ...modifiers, raw };
  const plain = /[PQRS]/.test(final) ? `O${final}` : `[${final === '~' ? number : ''}${final}`;
  return namedKey(plain, name, modifiers);
}

// The keys that Windows names by a number, without a character or with one that says too little.
const windowsSequences = {
  12: '[E', 33: '[5~', 34: '[6~', 35: '[F', 36: '[H', 37: '[D', 38: '[A', 39: '[C', 40: '[B', 45: '[2~', 46: '[3~',
};
const windowsCharacters = { 8: ['backspace', '\x7f'], 9: ['tab', '\t'], 13: ['enter', '\r'], 27: ['escape', ESC] };
const windowsKeypad = { 106: '*', 107: '+', 109: '-', 110: '.', 111: '/' };
const windowsPunctuation = { 187: '+', 188: ',', 189: '-', 190: '.' };
const ALT_KEY = 18;
const PAUSE_KEY = 19;
const MINUS_KEY = 189;

function windowsSequence(vk) {
  return vk >= 112 && vk < 112 + functionKeys.length ? functionKeys[vk - 112] : windowsSequences[vk];
}

// With Ctrl a record often has no character. Without the layout of the keyboard only these are certain.
function certainCharacter(vk, shift) {
  if (vk >= 65 && vk <= 90) return String.fromCharCode(vk).toLowerCase();
  if (vk >= 48 && vk <= 57) {
    const digit = String.fromCharCode(vk);
    return shift && !(digit in controlCodes) ? null : digit;
  }
  if (vk === 32) return ' ';
  if (vk in windowsKeypad) return windowsKeypad[vk];
  if (vk === MINUS_KEY && shift) return '_';
  if (shift) return null;
  return vk >= 96 && vk <= 105 ? String(vk - 96) : (windowsPunctuation[vk] ?? null);
}

// The character of one record of the key mode of Windows (`CSI ?9001h`), given as numbers. It comes with the key going
// down, or with Alt going up if it was entered as a number on the keypad.
function typedCharacter([vk, , code, isDown]) {
  return code && (isDown || vk === ALT_KEY) ? String.fromCharCode(code) : '';
}

// Gives { chars } for what types characters, which can be a part of a sequence or of a surrogate pair, { key } for
// other keys and null for what is neither.
function describeWindowsKey(record) {
  const [vk, , code, isDown, state] = record;
  const char = typedCharacter(record);
  if (char && (vk === 0 || vk === ALT_KEY)) return { chars: char };
  if (!isDown) return null;

  const isRightAlt = (state & 1) !== 0;
  const ctrl = (state & 12) !== 0;
  const shift = (state & 16) !== 0;
  // AltGr is right Alt with left Ctrl. If it gives no character, only Ctrl counts, as in the console itself.
  const alt = (state & 3) !== 0 && !(isRightAlt && ctrl);
  const modifiers = { ctrl, alt, shift };

  const sequence = windowsSequence(vk);
  if (sequence) return { key: namedKey(sequence, describeSequence(ESC + sequence).name, modifiers) };
  if (vk === PAUSE_KEY) return { key: { name: 'pause', ...modifiers, raw: '\x1a' } };
  if (vk in windowsCharacters) {
    const [name, plain] = windowsCharacters[vk];
    const raw = name === 'enter' && ctrl ? `${alt ? ESC : ''}\n` : encodeCharacter(plain, modifiers);
    return { key: { name, ...modifiers, raw } };
  }

  const isPrintable = code >= 32 && code !== 127;
  const isAltGr = (state & 3) !== 0 && ctrl;
  // Some layouts have AltGr as right Alt alone. Then the character is another than the key has without it.
  const isAltGrAlone = (state & 3) === 1 && !ctrl && char.toLowerCase() !== certainCharacter(vk, false);
  if (isPrintable && (isAltGr || isAltGrAlone || (!ctrl && !alt))) return { chars: char };
  const base = char || (ctrl ? certainCharacter(vk, shift) : null);
  if (!base) return null;
  const raw = (alt ? ESC : '') + (ctrl ? controlCharacter(base) : base);
  if (!ctrl) return { key: { ...describeCharacter(char), alt, raw } };
  const name = isPrintable ? describeCharacter(char).name : (certainCharacter(vk, false) ?? controlName(base));
  return { key: { name: name === ' ' ? 'space' : name, ...modifiers, raw } };
}

function controlName(char) {
  return char < ' ' ? String.fromCharCode(char.charCodeAt(0) + 64).toLowerCase() : char;
}

module.exports = { describeCharacter, describeSequence, describeWindowsKey, typedCharacter };
