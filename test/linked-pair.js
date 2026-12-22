const { duplexPair } = require('node:stream');

// Like the two ends of a pipe: if one is destroyed, the other closes too. Not every Node version does that for duplexPair.
function linkedPair() {
  const pair = duplexPair();
  const [one, other] = pair;
  one.on('close', () => other.destroy());
  other.on('close', () => one.destroy());
  return pair;
}

module.exports = { linkedPair };
