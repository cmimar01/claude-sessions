const fs = require('fs');

const LINE_FEED = 10;
// Parsing is slow and a transcript can be very large, so most lines are only searched.
const CALL = '"Skill"';
const PROMPT = '"type":"user"';
const RESULT = '"tool_result"';
const FAILURE = '"is_error":true';

// Calls `onLine` for each line from `start` on that has its end, and resolves to the position behind the last one.
async function readWholeLines(file, start, onLine) {
  let position = start;
  let pieces = [];
  for await (const chunk of fs.createReadStream(file, { start })) {
    let from = 0;
    for (let end = chunk.indexOf(LINE_FEED); end !== -1; end = chunk.indexOf(LINE_FEED, from)) {
      const line = Buffer.concat([...pieces, chunk.subarray(from, end)]);
      onLine(line);
      pieces = [];
      from = end + 1;
      position += line.length + 1;
    }
    pieces.push(chunk.subarray(from));
  }
  return position;
}

const textIn = (text, tag) => text.match(new RegExp(`<${tag}>(.*)</${tag}>`, 's'))?.[1].trim() ?? '';
const blocksOf = ({ message }) => (Array.isArray(message?.content) ? message.content.filter(Boolean) : []);

function promptOf(entry) {
  const content = entry.message?.content;
  return typeof content === 'string' ? content : (blocksOf(entry).find(({ type }) => type === 'text')?.text ?? '');
}

// Claude Code writes the name of a built-in command such as /login before the message, that of a skill after it.
function typedSkill(prompt) {
  if (typeof prompt !== 'string' || !prompt.startsWith('<command-message>')) return null;
  const skill = textIn(prompt.split('<command-args>')[0], 'command-name').replace(/^\//, '');
  return skill ? { skill, args: textIn(prompt, 'command-args') } : null;
}

function calledSkills(entry) {
  return blocksOf(entry)
    .filter(({ type, name, input }) => type === 'tool_use' && name === 'Skill' && input?.skill)
    .filter(({ input }) => typeof input.skill === 'string')
    .map(({ id, input: { skill, args } }) => ({ id, skill, args: typeof args === 'string' ? args : '' }));
}

// The user can leave out the plugin before the name.
function isSameSkill(typed, called) {
  return typed === called || (!typed.includes(':') && called.endsWith(`:${typed}`));
}

// The skills of one transcript. It only grows, so what was read once is not read again.
function createReader({ find, parse }) {
  let file;
  let position = 0;
  let starts = [];
  // The skill that began the current turn, until claude has called it too.
  let typed = null;
  let reading = Promise.resolve();

  function startOver() {
    position = 0;
    starts = [];
    typed = null;
  }

  function notePrompt(entry) {
    typed = typedSkill(promptOf(entry));
    if (typed) starts.push({ key: `${entry.timestamp} ${typed.skill}`, at: entry.timestamp, by: 'user', ...typed });
  }

  function noteCall({ timestamp }, { id, skill, args }) {
    if (typed && isSameSkill(typed.skill, skill)) typed = null;
    else starts.push({ key: id ?? `${timestamp} ${skill}`, at: timestamp, by: 'claude', skill, args });
  }

  function noteFailures(entry) {
    const failed = blocksOf(entry).filter((block) => block.is_error).map((block) => block.tool_use_id);
    starts = starts.filter(({ key }) => !failed.includes(key));
  }

  function readLine(line) {
    const isPrompt = line.includes(PROMPT) && !line.includes(RESULT);
    const isFailure = starts.length > 0 && line.includes(FAILURE);
    if (!isPrompt && !isFailure && !line.includes(CALL)) return;
    const entry = parse(line.toString());
    if (!entry || entry.isSidechain || entry.isMeta) return;
    if (entry.type === 'user' && !isPrompt) noteFailures(entry);
    if (Number.isNaN(Date.parse(entry.timestamp))) return;
    if (entry.type === 'user' && isPrompt) notePrompt(entry);
    if (entry.type === 'assistant') calledSkills(entry).forEach((call) => noteCall(entry, call));
  }

  async function readNew() {
    let size = file && (await sizeOf(file));
    if (size === undefined) {
      startOver();
      file = await find();
      size = file && (await sizeOf(file));
      if (size === undefined) return;
    }
    if (size < position) startOver();
    if (size > position) position = await readWholeLines(file, position, readLine);
  }

  return {
    // One after the other, as each goes on where the last one has stopped.
    async read() {
      const read = reading.then(readNew);
      reading = read.catch(() => {});
      await read;
      return starts;
    },
  };
}

async function sizeOf(file) {
  try {
    return (await fs.promises.stat(file)).size;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return undefined;
  }
}

// Which skills ran in a session, from its transcripts.
function createSkillHistory({ store, transcripts, emit }) {
  const readers = new Map();
  let askedIds = new Set();

  function readerOf(claudeSessionId) {
    if (!readers.has(claudeSessionId)) {
      const find = () => transcripts.transcriptPath(claudeSessionId);
      const parse = (line) => transcripts.parseJsonLine(line, 'Transcript');
      readers.set(claudeSessionId, createReader({ find, parse }));
    }
    return readers.get(claudeSessionId);
  }

  // The transcript of a fork can begin with a copy of that of its source.
  function beginOf({ forkOf, forkedAt, createdAt }) {
    return forkOf ? Date.parse(forkedAt ?? createdAt) : -Infinity;
  }

  async function list({ id }) {
    askedIds.add(id);
    const session = store.get(id);
    const claudeSessionIds = [...(session.earlierClaudeSessionIds ?? []), session.claudeSessionId];
    const found = await Promise.all(claudeSessionIds.map((claudeSessionId) => readerOf(claudeSessionId).read()));
    const begin = beginOf(session);
    const byKey = new Map(found.flat().map((start) => [start.key, start]));
    return [...byKey.values()]
      .filter((start) => Date.parse(start.at) >= begin)
      .sort((one, other) => Date.parse(one.at) - Date.parse(other.at))
      .map(({ at, skill, args, by }) => ({ at, skill, args, by }));
  }

  // After everything that can have started a skill. Whoever wants to know asks again.
  function noteProgress(id) {
    if (askedIds.has(id)) emit('skill-history-changed', { id });
  }

  return { list, noteProgress, forget: () => (askedIds = new Set()) };
}

module.exports = { createSkillHistory };
