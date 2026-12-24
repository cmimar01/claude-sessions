const fs = require('fs');
const path = require('path');

const API_VERSION = 1;
const idPattern = /^[a-z0-9][a-z0-9-]*$/;
const namePattern = /^[a-zA-Z][a-zA-Z0-9]*$/;
const defaults = { text: '', checkbox: false };
const isText = (value) => typeof value === 'string';
const isValueOf = { text: isText, checkbox: (value) => typeof value === 'boolean' };

function checkSetting(setting) {
  const { name, label, type = 'text', hint = '' } = setting ?? {};
  if (!isText(name) || !namePattern.test(name)) throw new Error('Eine Einstellung hat keinen gültigen Namen.');
  if (!Object.hasOwn(defaults, type)) throw new Error(`Die Einstellung ${name} hat den unbekannten Typ «${type}».`);
  const value = setting.default ?? defaults[type];
  if (!isValueOf[type](value)) throw new Error(`Der Vorgabewert der Einstellung ${name} passt nicht zu ihrem Typ.`);
  return { name, label: isText(label) ? label : name, type, hint: String(hint), default: value };
}

// What plugin.json says. Nothing of the plugin runs for that.
function checkManifest(id, manifest) {
  const { api, name, description = '', scope = 'session', settings = [] } = manifest ?? {};
  if (api !== API_VERSION) {
    throw new Error(`Das Plugin ist für die Schnittstelle ${api ?? '(fehlt)'}, diese Version hat die ${API_VERSION}.`);
  }
  if (!['session', 'app'].includes(scope)) throw new Error(`Unbekannter scope «${scope}», möglich sind session und app.`);
  if (!Array.isArray(settings)) throw new Error('settings muss eine Liste sein.');
  return {
    id,
    name: isText(name) && name ? name : id,
    description: String(description),
    scope,
    refreshAfterTools: Boolean(manifest.refreshAfterTools),
    settings: settings.map(checkSetting),
  };
}

function readManifest(dir, id) {
  const base = { id, dir, name: id, description: '', scope: 'app', refreshAfterTools: false, settings: [] };
  try {
    const text = fs.readFileSync(path.join(dir, 'plugin.json'), 'utf8').replace(/^\ufeff/, '');
    return { ...base, ...checkManifest(id, JSON.parse(text)), problem: null };
  } catch (error) {
    const isUnreadable = error instanceof SyntaxError;
    const problem = isUnreadable ? `plugin.json ist kein gültiges JSON: ${error.message}` : error.message;
    return { ...base, problem };
  }
}

// The plugins in the folder, also those that cannot run, with what is wrong as `problem`.
function findPlugins(folder) {
  let names;
  try {
    names = fs.readdirSync(folder);
  } catch {
    // Usually there is none. Whatever else it is, the sessions do not need the plugins.
    return [];
  }
  return names
    .filter((name) => idPattern.test(name) && fs.existsSync(path.join(folder, name, 'plugin.json')))
    .sort()
    .map((name) => readManifest(path.join(folder, name), name));
}

module.exports = { API_VERSION, checkManifest, findPlugins, isValueOf };
