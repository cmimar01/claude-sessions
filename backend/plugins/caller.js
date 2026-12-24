const { components } = require('./components');
const { pluginError } = require('./error');

// What the app asks of a plugin, the same in its own process and for one that comes with the app.
function createCaller({ backend, view }) {
  return {
    async view(context) {
      const state = await backend.load(context);
      return view(state, components);
    },
    async run({ action, value, ...context }) {
      const { actions = {} } = backend;
      if (!Object.hasOwn(actions, action)) throw pluginError(`backend.js kennt die Aktion «${action}» nicht.`);
      return actions[action]({ ...context, value });
    },
  };
}

module.exports = { createCaller };
