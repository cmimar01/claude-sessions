// Runs `run` at an interval without keeping the process alive. While it is still running it is not started again.
// Nobody would catch an exception in a timer, it would end the backend.
function createRepeater({ run, intervalMs, onError }) {
  let isRunning = false;

  async function runNow() {
    if (isRunning) return;
    isRunning = true;
    try {
      await run();
    } catch (error) {
      onError(error);
    } finally {
      isRunning = false;
    }
  }

  const timer = setInterval(runNow, intervalMs);
  timer.unref();
  return { runNow, stop: () => clearInterval(timer) };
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
