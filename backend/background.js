// Runs `run` at an interval without keeping the process alive. While it is still running it is not started again.
// Nobody would catch an exception in a timer, it would end the backend. `run` gets a signal that is aborted by `stop`.
function createRepeater({ run, intervalMs, onError }) {
  const stopping = new AbortController();
  let isRunning = false;

  async function runNow() {
    if (isRunning) return;
    isRunning = true;
    try {
      await run({ signal: stopping.signal });
    } catch (error) {
      onError(error);
    } finally {
      isRunning = false;
    }
  }

  const timer = setInterval(runNow, intervalMs);
  timer.unref();
  function stop() {
    clearInterval(timer);
    stopping.abort();
  }

  return { runNow, stop };
}

// Never runs twice at once. Whoever asks during a run gets the one after it, which also sees what has changed since.
function createSingleRun(run) {
  let current = null;
  let next = null;

  async function runNext() {
    await current?.catch(() => {});
    next = null;
    return request();
  }

  function request() {
    if (current) return (next ??= runNext());
    current = run().finally(() => (current = null));
    return current;
  }

  return request;
}

module.exports = { createRepeater, createSingleRun };
