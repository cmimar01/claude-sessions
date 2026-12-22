const { applyEvent, emptyState } = require('../client/session-list');
const { createController } = require('../tui/controller');

const session = (id, fields) => ({ id, name: `Name ${id}`, cwd: 'C:\\src', archived: false, ...fields });
const asked = ({ dialog }) => dialog.rows.map(({ text }) => text).join('\n');
const running = { running: ['a', 'b', 'c'] };
const sessions = [
  session('a', { createdAt: '2026-01-05', note: 'Haus' }),
  session('b', { createdAt: '2026-01-04' }),
  session('c', { createdAt: '2026-01-03', note: 'Haus' }),
  session('old', { createdAt: '2026-01-02', archived: true }),
];

// The controller with a client that notes the calls. `answers` are the results by method, an error is thrown and a
// function gets the params.
function setup({ state = {}, answers = {}, size = { cols: 120, rows: 32 }, repeatMs } = {}) {
  const calls = [];
  const left = [];
  const opened = [];
  const copied = [];
  let bells = 0;
  let clock = 1000000;
  const answer = async (method, params) => {
    calls.push([method, params]);
    if (answers[method] instanceof Error) throw answers[method];
    const result = answers[method];
    return (typeof result === 'function' ? await result(params) : result) ?? null;
  };
  const client = {
    state: { ...emptyState, store: { defaultCwd: '', sessions }, ...state },
    isConnected: async () => true,
    call: answer,
    attach: (params) => answer('attach', params),
    shutdown: () => answer('shutdown'),
    start: () => answer('start'),
    // Asks as the real one does: before if sessions run, and again if the backend refuses because of new ones.
    async installAppUpdate({ pids, restart, confirm }) {
      let endSessions = false;
      let mustAsk = client.state.running.length > 0;
      for (;;) {
        if (mustAsk && !(await confirm())) return false;
        endSessions = mustAsk;
        try {
          await answer('install-app-update', { pids, restart, endSessions });
          return true;
        } catch (error) {
          if (error.code !== 'sessions-running') throw error;
          mustAsk = true;
        }
      }
    },
  };
  const controller = createController({
    client,
    size: () => size,
    onChange: () => {},
    onBell: () => bells++,
    leave: (code, text) => left.push([code, text]),
    shell: {
      openPath: async (target) => (opened.push(target), answers.openPath ?? ''),
      openExternal: async (url) => void opened.push(url),
    },
    copy: (text) => copied.push(text),
    now: () => clock,
    ...(repeatMs && { repeatMs }),
  });
  function event(name, params) {
    const before = client.state;
    client.state = applyEvent(client.state, name, params);
    controller.handleEvent(name, params, before);
  }
  const key = (name, modifiers) => controller.handleInput({ type: 'key', name, ...modifiers });
  const type = (text) => controller.handleInput({ type: 'text', text, raw: text });
  const paste = (text) => controller.handleInput({ type: 'paste', text });
  event('connection-changed', { status: 'connected', wasLost: false });
  event('state', client.state);
  calls.length = 0;
  return {
    calls,
    left,
    client,
    controller,
    event,
    key,
    type,
    paste,
    opened,
    copied,
    bells: () => bells,
    view: () => controller.model().view,
    model: () => controller.model(),
    later: (ms) => (clock += ms),
    ctrlC: () => key('c', { ctrl: true }),
  };
}

module.exports = { asked, running, sessions, setup };
