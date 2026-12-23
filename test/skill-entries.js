// Lines of a transcript in the form that Claude Code 2.1.353 and 2.1.355 write, with made up content.
let count = 0;
const nextId = (start) => `${start}_${String(++count).padStart(6, '0')}`;
const base = (type, at) => ({ parentUuid: null, isSidechain: false, type, uuid: nextId('uuid'), timestamp: at });

const said = (at, text) => ({
  ...base('assistant', at),
  message: { role: 'assistant', content: [{ type: 'text', text }] },
});

function used(at, name, input) {
  const content = [{ type: 'tool_use', id: nextId('toolu'), name, input, caller: { type: 'direct' } }];
  return { ...base('assistant', at), message: { role: 'assistant', content } };
}

const called = (at, skill, args) => used(at, 'Skill', { skill, ...(args !== undefined && { args }) });

const prompted = (at, content) => ({
  ...base('user', at),
  promptId: nextId('prompt'),
  origin: { kind: 'human' },
  message: { role: 'user', content },
});

const typed = (at, skill, args = '') =>
  prompted(
    at,
    `<command-message>${skill}</command-message>\n<command-name>/${skill}</command-name>\n<command-args>${args}</command-args>`,
  );

const builtIn = (at, name) => ({
  ...base('user', at),
  rowSource: 'local',
  message: {
    role: 'user',
    content: `<command-name>/${name}</command-name>\n<command-message>${name}</command-message>\n<command-args></command-args>`,
  },
});

// What Claude Code adds after a skill has started.
const instructions = (at, skill) => ({
  ...base('user', at),
  isMeta: true,
  message: { role: 'user', content: [{ type: 'text', text: `Base directory for this skill: /skills/${skill}\n\n# ${skill}` }] },
});

function resultOf({ timestamp, message }, isError = false) {
  const [{ id }] = message.content;
  const result = { type: 'tool_result', tool_use_id: id, content: 'Launching skill', ...(isError && { is_error: true }) };
  return { ...base('user', timestamp), message: { role: 'user', content: [result] } };
}

// Claude Code notes what it has sent, with the same tool call once more.
const requestBlob = ({ message }) => ({ type: 'api-request-blob', sessionId: 's', hash: 'h', message });

module.exports = { builtIn, called, instructions, prompted, requestBlob, resultOf, said, typed, used };
