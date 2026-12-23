const { isDeepStrictEqual } = require('util');
const { findExecutables, launchPlan } = require('./launch-plan');

// What the UI shows for confirmation before it launches the plan.
function describePlan({ cwd, setup, claudeLine }, setupCwd) {
  const setupDetail = setup.length
    ? [`Vorbereitung, einmalig in ${setupCwd}:`, ...setup.map((command) => `  ${command}`), '']
    : [];
  return [`Arbeitsverzeichnis: ${cwd}`, '', ...setupDetail, claudeLine].join('\n');
}

// The UI can only launch what the backend has read from a selection itself: the last plan it got for a session, once.
function createLaunches({ store, homeDir, env, create }) {
  let plans = new Map();

  async function plan({ id, text }) {
    const { cwd } = store.get(id);
    // After `forget` this is no longer the current one, a plan for a UI that has gone is then dropped.
    const plansOfUi = plans;
    plansOfUi.delete(id);
    const plan = launchPlan(text, cwd, { homeDir, env, isExecutable: await findExecutables(text, env) });
    if (!plan) return null;
    const offered = { ...plan, setupCwd: cwd, detail: describePlan(plan, cwd) };
    plansOfUi.set(id, offered);
    return offered;
  }

  function launch({ id, plan }) {
    const offered = plans.get(id);
    if (!offered || !isDeepStrictEqual(plan, offered)) {
      throw Object.assign(new Error('Diese Befehle hat das Backend nicht vorgeschlagen.'), { code: 'unknown-plan' });
    }
    plans.delete(id);
    return create(offered);
  }

  function forget() {
    plans = new Map();
  }

  return { plan, launch, forget };
}

module.exports = { createLaunches };
