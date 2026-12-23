const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { PassThrough } = require('node:stream');
const { PROTOCOL_VERSION, backendProof, isProof, readMessages, uiProof, writeMessage } = require('../backend/protocol');

function readAll(options) {
  const stream = new PassThrough();
  const messages = [];
  const reader = readMessages(stream, (message) => messages.push(message), options);
  return { stream, messages, reader };
}

function settled() {
  return new Promise(setImmediate);
}

test('the protocol version is 1', () => {
  assert.equal(PROTOCOL_VERSION, 1);
});

test('both sides prove the token with an HMAC over their role and the nonce', () => {
  const hmac = (text) => crypto.createHmac('sha256', 'secret').update(text).digest('hex');
  assert.equal(uiProof('secret', 'n1'), hmac('ui:n1'));
  assert.equal(backendProof('secret', 'n1'), hmac('backend:n1'));
});

test('only the identical proof is accepted', () => {
  const proof = uiProof('secret', 'n1');
  assert.equal(isProof(proof, proof), true);
  for (const wrong of [uiProof('secret', 'n2'), backendProof('secret', 'n1'), '', 'ü'.repeat(64), undefined, 42, { length: 64 }]) {
    assert.equal(isProof(wrong, proof), false);
  }
});

test('a written message is read back unchanged, including line breaks in its texts', async () => {
  const { stream, messages } = readAll();
  const message = { id: 1, method: 'write', params: { data: 'a\nb\r\n✻ ü' } };
  writeMessage(stream, message);
  await settled();
  assert.deepEqual(messages, [message]);
});

test('a message split inside a multi-byte character arrives intact', async () => {
  const { stream, messages } = readAll();
  const bytes = Buffer.from('{"event":"x","params":{"text":"✻"}}\n');
  const inside = bytes.indexOf(Buffer.from('✻')) + 1;
  stream.write(bytes.subarray(0, inside));
  await settled();
  assert.deepEqual(messages, []);
  stream.write(bytes.subarray(inside));
  await settled();
  assert.deepEqual(messages, [{ event: 'x', params: { text: '✻' } }]);
});

test('two messages in one chunk arrive one after the other', async () => {
  const { stream, messages } = readAll();
  stream.write('{"id":1}\n{"id":2}\n');
  await settled();
  assert.deepEqual(messages, [{ id: 1 }, { id: 2 }]);
});

test('a line over the limit destroys the stream even before it ends', async () => {
  const { stream, messages } = readAll({ maxLineBytes: 10 });
  stream.write('{"id":1}\n');
  stream.write('{"id":');
  stream.write('123456789');
  await settled();
  assert.deepEqual(messages, [{ id: 1 }]);
  assert.equal(stream.destroyed, true);
});

test('the limit can be lifted while reading', async () => {
  const { stream, messages, reader } = readAll({ maxLineBytes: 10 });
  reader.setMaxLineBytes(Infinity);
  stream.write('{"id":123456789}\n');
  await settled();
  assert.deepEqual(messages, [{ id: 123456789 }]);
});

for (const line of ['no json', '', 'null', '[]', '"text"', '{"id":1,"params":[]}', '{"id":1,"params":null}']) {
  test(`the line ${JSON.stringify(line)} is no message and destroys the stream`, async () => {
    const { stream, messages } = readAll();
    stream.write(`${line}\n{"id":2}\n`);
    await settled();
    assert.deepEqual(messages, []);
    assert.equal(stream.destroyed, true);
  });
}

test('nothing is read after the handler has destroyed the stream', async () => {
  const stream = new PassThrough();
  const messages = [];
  readMessages(stream, (message) => {
    messages.push(message);
    stream.destroy();
  });
  stream.write('{"id":1}\n{"id":2}\n');
  await settled();
  assert.deepEqual(messages, [{ id: 1 }]);
});

test('writing to an ended stream is ignored', async () => {
  const { stream } = readAll();
  const errors = [];
  stream.on('error', (err) => errors.push(err));
  stream.end();
  writeMessage(stream, { id: 1 });
  await settled();
  assert.deepEqual(errors, []);
});
