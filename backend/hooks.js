const crypto = require('crypto');
const http = require('http');
const path = require('path');
const { describeError } = require('./log');
const { truncate } = require('./text');

const autoNameLength = 40;
const curlExecutable =
  process.platform === 'win32' ? path.join(process.env.SystemRoot, 'System32', 'curl.exe') : 'curl';

function permissionSummary(input = {}) {
  const detail = input.command ?? input.file_path ?? input.notebook_path ?? input.url ?? input.pattern ?? input.path;
  return detail === undefined ? '' : String(detail).replace(/\s+/g, ' ').trim();
}

function nameFromPrompt(session, prompt) {
  if (!session.autoNamed) return {};
  const text = (prompt ?? '').replace(/\s+/g, ' ').trim();
  // Slash commands like /clear or /model say nothing about the session's topic.
  if (!text || text.startsWith('/')) return {};
  return { name: truncate(text, autoNameLength), autoNamed: false };
}

function linkContext(session) {
  if (!session.link) return undefined;
  return JSON.stringify({
    hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: `Diese Session gehört zu ${session.link}` },
  });
}

// The earlier transcripts of a session still belong to it, for example after /clear. A session that has just forked its
// source has an id that claude does not know, see sessions.js, and from now on it is on its own. As it can fork the
// source again, the time is kept for each id.
function changedClaudeSession({ id, claudeSessionId, earlierClaudeSessionIds = [], forkOf, forkTimes }, newId) {
  const hasForked = Boolean(forkOf) && claudeSessionId === id;
  if (hasForked) return { claudeSessionId: newId, forkTimes: { ...forkTimes, [newId]: new Date().toISOString() } };
  const earlier = new Set([...earlierClaudeSessionIds, claudeSessionId]);
  earlier.delete(newId);
  return { claudeSessionId: newId, earlierClaudeSessionIds: [...earlier] };
}

// What it returns is the answer to the hook, Claude Code reads it. `onProgress` follows the end of a tool call or a turn.
function handleHookEvent({ session, event, status, store, onStop, onProgress }) {
  const { id } = session;
  switch (event.hook_event_name) {
    case 'SessionStart': {
      status.setBusy(id, false);
      status.clearPermission(id);
      const isNewClaudeSession = event.session_id && event.session_id !== session.claudeSessionId;
      if (isNewClaudeSession) store.update(id, changedClaudeSession(session, event.session_id));
      return linkContext(session);
    }
    case 'UserPromptSubmit':
      store.update(id, { lastPromptAt: new Date().toISOString(), ...nameFromPrompt(session, event.prompt) });
      status.clearPermission(id);
      status.setBusy(id, true);
      return;
    case 'PostToolUse':
    case 'PostToolUseFailure':
      status.noteToolEnd(id, event.tool_name, event.agent_id);
      if (!status.hasPermission(id)) status.setBusy(id, true);
      onProgress(id);
      return;
    case 'PermissionRequest':
      status.setBusy(id, false);
      status.setPermission(id, event.tool_name ?? 'Werkzeug', permissionSummary(event.tool_input), event.agent_id);
      return;
    case 'Notification':
      status.setBusy(id, false);
      if (event.notification_type === 'elicitation_dialog') {
        // It does not say whether an agent asks.
        status.setPermission(id, 'Rückfrage', event.message ?? '', null);
      }
      return;
    case 'Stop':
      status.clearPermission(id);
      status.setBusy(id, false);
      onProgress(id);
      onStop(id);
      return;
  }
}

function parseEvent(body) {
  try {
    const event = JSON.parse(body);
    return typeof event === 'object' ? event : null;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return null;
  }
}

function createHooks({ onEvent, log }) {
  const token = crypto.randomUUID();
  const prefix = `/${token}/`;
  let urlBase;

  // An exception here must not end the backend and with it every session.
  function answer(id, body) {
    const event = parseEvent(body);
    if (!event) {
      log(`Hook mit ungültigem JSON für Eintrag ${id} ignoriert`);
      return undefined;
    }
    try {
      return onEvent(id, event);
    } catch (error) {
      log(`Hook für Eintrag ${id} fehlgeschlagen: ${describeError(error)}`);
      return undefined;
    }
  }

  const server = http.createServer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => res.end((req.url.startsWith(prefix) && answer(req.url.slice(prefix.length), body)) || ''));
  });

  function start() {
    return new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        server.off('error', reject);
        urlBase = `http://127.0.0.1:${server.address().port}/${token}`;
        resolve();
      });
    });
  }

  function stop() {
    server.close();
    server.closeAllConnections();
  }

  function settingsFor(id) {
    const forwardToBackend = {
      type: 'command',
      command: curlExecutable,
      args: ['-s', '-H', 'Content-Type: application/json', '--data-binary', '@-', `${urlBase}/${id}`],
    };
    const forward = (matcher) => [{ ...(matcher && { matcher }), hooks: [forwardToBackend] }];
    return JSON.stringify({
      hooks: {
        SessionStart: forward(),
        UserPromptSubmit: forward(),
        PostToolUse: forward(),
        PostToolUseFailure: forward(),
        PermissionRequest: forward(),
        Stop: forward(),
        Notification: forward('permission_prompt|elicitation_dialog'),
      },
    });
  }

  return { start, stop, settingsFor };
}

module.exports = { createHooks, handleHookEvent };
