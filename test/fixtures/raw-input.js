// Tells what the next input of a program looks like that has asked the terminal for nothing but single keys.
process.stdin.setRawMode(true);
process.stdin.once('data', (data) => {
  process.stdout.write(`empfangen ${JSON.stringify(data.toString())}`, () => process.exit(0));
});
process.stdout.write('lauscht');
