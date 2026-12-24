const { checkPanel, components } = require('../backend/plugins/components');
const { createSkillHistoryPlugin } = require('../backend/plugins/skill-history');

// A panel as the backend gives it to the UIs. `build` gets the components.
const panelOf = (build) => checkPanel(build(components));
const skillPanel = (entries) => checkPanel(createSkillHistoryPlugin().create().view(entries, components));

// A plugin in the state of the backend.
const pluginOf = (id, { isOpen = true, ...fields } = {}) => ({
  id,
  name: id,
  description: '',
  scope: 'session',
  problem: null,
  isBuiltIn: false,
  isEnabled: true,
  settings: [],
  isOpen: { gui: isOpen, tui: isOpen },
  ...fields,
});

module.exports = { panelOf, pluginOf, skillPanel };
