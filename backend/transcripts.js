const fs = require('fs');
const path = require('path');
const { exists, isFolder } = require('./files');
const { describeError } = require('./log');

const IMAGE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

// Transcripts and the history can be very large. readline does not do: it also splits at U+2028, which JSON leaves as
// it is within a text.
async function* readLines(file) {
  let pieces = [];
  for await (const chunk of fs.createReadStream(file, { encoding: 'utf8' })) {
    const [first, ...others] = chunk.split('\n');
    pieces.push(first);
    if (others.length === 0) continue;
    yield pieces.join('');
    pieces = [others.pop()];
    yield* others;
  }
  yield pieces.join('');
}

function promptText({ display, pastedContents = {} }) {
  return display.replace(/\[Pasted text #(\d+)[^\]]*\]/g, (placeholder, pasteId) => {
    const paste = pastedContents[pasteId];
    return paste?.type === 'text' ? paste.content : placeholder;
  });
}

// What Claude Code has stored about the sessions, and the files their output names.
function createTranscripts({ store, sessions, homeDir, imageDir, env, log }) {
  const claudeHome = path.join(homeDir, '.claude');
  const projectsDir = path.join(claudeHome, 'projects');
  const historyPath = path.join(claudeHome, 'history.jsonl');

  function parseJsonLine(line, fileName) {
    try {
      return JSON.parse(line);
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      log(`Unlesbare Zeile in ${fileName} übersprungen`);
      return undefined;
    }
  }

  async function transcriptPath(claudeSessionId) {
    if (!(await exists(projectsDir))) return undefined;
    for (const dir of await fs.promises.readdir(projectsDir)) {
      const file = path.join(projectsDir, dir, `${claudeSessionId}.jsonl`);
      if (await exists(file)) return file;
    }
    return undefined;
  }

  // The prompts of the session, the latest first.
  async function promptHistory({ id }) {
    const { claudeSessionId } = store.get(id);
    if (!(await exists(historyPath))) return [];
    const prompts = [];
    for await (const line of readLines(historyPath)) {
      if (!line.includes(claudeSessionId)) continue;
      const entry = parseJsonLine(line, 'history.jsonl');
      if (entry?.sessionId === claudeSessionId) prompts.push(promptText(entry));
    }
    return prompts.reverse();
  }

  // The latest entry wins if the number occurs several times.
  async function imageSource(transcript, imageNumber) {
    let latest;
    for await (const line of readLines(transcript)) {
      if (!line.includes('"imagePasteIds"')) continue;
      const entry = parseJsonLine(line, 'Transcript');
      if (entry?.imagePasteIds?.includes(imageNumber)) latest = entry;
    }
    const images = latest?.message.content.filter((block) => block.type === 'image');
    return images?.[latest.imagePasteIds.indexOf(imageNumber)]?.source;
  }

  // Resolves to the path of the image, written to a file for the UI to open, or null.
  async function pastedImage({ id, number }) {
    const { claudeSessionId } = store.get(id);
    const transcript = await transcriptPath(claudeSessionId);
    const image = transcript && (await imageSource(transcript, number));
    if (image?.type !== 'base64') return null;
    const extension = image.media_type.split('/')[1].replace('jpeg', 'jpg');
    const imageFile = path.join(imageDir, `${claudeSessionId}-${number}.${extension}`);
    await fs.promises.mkdir(imageDir, { recursive: true });
    await fs.promises.writeFile(imageFile, Buffer.from(image.data, 'base64'));
    return imageFile;
  }

  async function removeOldImages() {
    if (!(await exists(imageDir))) return;
    const oldestKeptMs = Date.now() - IMAGE_MAX_AGE_MS;
    for (const name of await fs.promises.readdir(imageDir)) {
      const file = path.join(imageDir, name);
      try {
        if ((await fs.promises.stat(file)).mtimeMs < oldestKeptMs) await fs.promises.rm(file);
      } catch (error) {
        log(`Altes Bild ${name} liess sich nicht löschen: ${describeError(error)}`);
      }
    }
  }

  function resolveTerminalPath(cwd, candidate) {
    const [, file] = candidate.match(/^(.*?)(?::\d+(?::\d+)?)?$/s);
    const expanded = file
      .replace(/^~(?=[\\/])/, () => homeDir)
      .replace(/^%([^%]+)%(?=[\\/])/, (reference, name) => env[name] ?? reference);
    return path.resolve(cwd, expanded);
  }

  // The first candidate that exists, or null.
  async function findFile({ id, candidates }) {
    const { cwd } = store.get(id);
    for (const candidate of candidates) {
      const file = resolveTerminalPath(cwd, candidate);
      if (await exists(file)) return { candidate, file, isDirectory: await isFolder(file) };
    }
    return null;
  }

  async function transcriptIds() {
    const ids = new Set();
    for (const entry of await fs.promises.readdir(projectsDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const files = await fs.promises.readdir(path.join(projectsDir, entry.name));
      files.filter((file) => file.endsWith('.jsonl')).forEach((file) => ids.add(path.basename(file, '.jsonl')));
    }
    return ids;
  }

  // Someone has deleted the transcript, for example in Claude Desktop. If a folder cannot be read this throws before
  // anything is removed. A session that is started while the folders are being read stays. If the backend stops
  // meanwhile, the list may already belong to the next one.
  async function removeOrphans({ signal } = {}) {
    const canBeOrphan = (session) => Boolean(session.lastPromptAt) && !sessions.isRunning(session.id);
    const candidates = store.state.sessions.filter(canBeOrphan);
    if (candidates.length === 0 || !(await exists(projectsDir))) return;
    const existing = await transcriptIds();
    if (signal?.aborted) return;
    const orphans = candidates
      .filter((session) => canBeOrphan(session) && !existing.has(session.claudeSessionId))
      .map(({ id }) => id);
    if (orphans.length === 0) return;
    log(`Entferne Einträge ohne Claude-Transcript: ${orphans.join(', ')}`);
    sessions.removeAll(orphans);
  }

  return { promptHistory, pastedImage, removeOldImages, findFile, removeOrphans, transcriptPath, parseJsonLine };
}

module.exports = { createTranscripts };
