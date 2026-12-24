// What happens to the files, images, folders and links of a session. `call` asks the backend, `shell` opens things on
// this computer: `showItemInFolder`, `openPath` (resolves to a text if it fails), `openExternal` and `beep`.
// Loaded with `require` and as a script in the window, hence the function around everything.
(() => {
  function isWebUrl(text) {
    return URL.canParse(text) && ['http:', 'https:'].includes(new URL(text).protocol);
  }

  function createDesktop({ call, shell }) {
    async function open(target) {
      const problem = await shell.openPath(target);
      if (problem) throw new Error(`${target} liess sich nicht öffnen: ${problem}`);
    }

    // The first of the candidates that exists.
    async function openFile(id, candidates) {
      const found = await call('find-file', { id, candidates });
      if (!found) return shell.beep();
      return found.isDirectory ? open(found.file) : shell.showItemInFolder(found.file);
    }

    async function openImage(id, number) {
      const file = await call('pasted-image', { id, number });
      return file ? open(file) : shell.beep();
    }

    async function openLink(url) {
      if (isWebUrl(url)) await shell.openExternal(url);
    }

    // What an action of a plugin wants to be opened.
    async function openResult({ openLink: url, openFolder: folder }) {
      if (url) await openLink(url);
      if (folder) await open(folder);
    }

    return { openFile, openImage, openFolder: open, openLink, openResult };
  }

  const desktop = { createDesktop, isWebUrl };
  if (typeof module === 'object') module.exports = desktop;
  else globalThis.desktop = desktop;
})();
