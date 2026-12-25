const { checkManifest } = require('./manifest');

const origins = { user: 'Du', claude: 'Claude' };
const longOrigins = { user: 'von dir getippt', claude: 'von Claude aufgerufen' };

const manifest = checkManifest('skill-history', {
  api: 1,
  name: 'Skill-Verlauf',
  description: 'Zeigt, welche Skills in der gewählten Session gelaufen sind.',
  scope: 'session',
  refreshAfterTools: true,
});

// The place counted from the oldest one is the id, so that a new skill changes none of them.
function view(entries, { panel, row, time, text, expandable }) {
  if (!entries) return null;
  const rows = entries.map(({ at, skill, args, by }, index) => {
    // The end says more, before it stands the plugin.
    const props = { id: index, title: skill, hint: longOrigins[by], keepEnd: true };
    return row(props, time(at), text(origins[by]), expandable(args));
  });
  return panel({ title: `Skill-Verlauf (${entries.length})`, empty: 'Noch kein Skill benutzt.', followEnd: true }, rows);
}

// Comes with the app and runs in the backend, as it shares the transcripts with it.
function createSkillHistoryPlugin(skillHistory) {
  const backend = { load: ({ session }) => (session ? skillHistory.list({ id: session.id }) : null) };
  return { manifest, create: () => ({ backend, view }) };
}

module.exports = { createSkillHistoryPlugin };
