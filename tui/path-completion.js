// The path belongs to the computer of the backend, so its form decides and not the platform of this process.
const isWindowsPath = (path) => /^([a-z]:|\\\\)/i.test(path);

function splitPath(path) {
  const start = path.search(isWindowsPath(path) ? /[^\\/]*$/ : /[^/]*$/);
  return { folder: path.slice(0, start), begun: path.slice(start) };
}

// The folder in which the last part of the path is looked for, null if there is none yet.
const folderOf = (path) => splitPath(path).folder || null;

function commonStart(names, fold) {
  const [first, ...others] = names.map((name) => [...name]);
  const isCommon = (char, index) => others.every((other) => fold(other[index] ?? '') === fold(char));
  const end = first.findIndex((char, index) => !isCommon(char, index));
  return (end === -1 ? first : first.slice(0, end)).join('');
}

// Completes the last part from the `names` of the folders there. Gives the new path and, if it is still open, the names
// that are possible, or null if none is.
function completePath(path, names) {
  const { folder, begun } = splitPath(path);
  const isWindows = isWindowsPath(path);
  const fold = (text) => (isWindows ? text.toLowerCase() : text);
  const matches = names.filter((name) => fold(name).startsWith(fold(begun)));
  if (matches.length === 0) return null;
  if (matches.length === 1) return { value: folder + matches[0] + folder.at(-1), names: [] };
  const common = commonStart(matches, fold);
  // What is typed stays as it is if nothing is added.
  return { value: folder + (common.length > begun.length ? common : begun), names: matches };
}

// Without the separator at the end that the completion adds, except for a root.
function withoutEnd(path) {
  const end = isWindowsPath(path) ? /(?<=[^\\/:])[\\/]+$/ : /(?<=[^/])\/+$/;
  return path.replace(end, '');
}

module.exports = { completePath, folderOf, withoutEnd };
