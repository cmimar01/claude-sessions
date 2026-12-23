const crypto = require('crypto');

const PROTOCOL_VERSION = 1;
// Until the other side has proven that it knows the token.
const UNPROVEN_MAX_LINE_BYTES = 64 * 1024;
const END_TIMEOUT_MS = 1000;
const lineFeed = 0x0a;

function hmac(token, text) {
  return crypto.createHmac('sha256', token).update(text).digest('hex');
}

function uiProof(token, nonce) {
  return hmac(token, `ui:${nonce}`);
}

function backendProof(token, nonce) {
  return hmac(token, `backend:${nonce}`);
}

// Takes the same time wherever the two differ. The length is no secret.
function isProof(candidate, expected) {
  if (typeof candidate !== 'string') return false;
  const [given, wanted] = [Buffer.from(candidate), Buffer.from(expected)];
  return given.length === wanted.length && crypto.timingSafeEqual(given, wanted);
}

function isObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseMessage(line) {
  try {
    const message = JSON.parse(line);
    const isMessage = isObject(message) && (message.params === undefined || isObject(message.params));
    return isMessage ? message : null;
  } catch {
    return null;
  }
}

// A line over the limit or one that is no message destroys the stream: the other side does not speak this protocol.
function readMessages(stream, onMessage, { maxLineBytes = Infinity } = {}) {
  let limit = maxLineBytes;
  let parts = [];
  let length = 0;

  stream.on('data', (chunk) => {
    let start = 0;
    while (!stream.destroyed) {
      const end = chunk.indexOf(lineFeed, start);
      const part = chunk.subarray(start, end === -1 ? chunk.length : end);
      length += part.length;
      if (length > limit) {
        stream.destroy();
        return;
      }
      parts.push(part);
      if (end === -1) return;

      const message = parseMessage(Buffer.concat(parts).toString('utf8'));
      parts = [];
      length = 0;
      start = end + 1;
      if (message) onMessage(message);
      else stream.destroy();
    }
  });

  return { setMaxLineBytes: (bytes) => (limit = bytes) };
}

function encodeMessage(message) {
  return `${JSON.stringify(message)}\n`;
}

function writeMessage(stream, message) {
  const line = encodeMessage(message);
  if (stream.writable) stream.write(line);
}

// Delivers what has been written, but does not wait forever for a peer that no longer reads.
function endStream(stream) {
  stream.end(() => stream.destroy());
  setTimeout(() => stream.destroy(), END_TIMEOUT_MS).unref();
}

module.exports = {
  PROTOCOL_VERSION,
  UNPROVEN_MAX_LINE_BYTES,
  uiProof,
  backendProof,
  isProof,
  readMessages,
  encodeMessage,
  writeMessage,
  endStream,
};
