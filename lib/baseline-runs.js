import { executeBaselineRun } from "../baseline-run.js";

const runs = globalThis.__loopcheckBaselineRuns ??= new Map();

export const getBaselineRun = (id) => runs.get(id);

export const startBaselineRun = (definition) => {
  const id = crypto.randomUUID();
  const live = { id, status: "starting", terminal: null, stopReason: null, workspace: null, threadId: null, events: [] };
  runs.set(id, live);
  // ponytail: retain only the latest 50 live records; SQLite owns durable history.
  while (runs.size > 50) runs.delete(runs.keys().next().value);
  void executeBaselineRun(definition, {
    repository: process.cwd(),
    runId: id,
    onEvent: (event) => { live.status = "running"; live.events.push(event); },
  }).then((run) => Object.assign(live, run)).catch((error) => Object.assign(live, { status: "completed", terminal: "run-error", stopReason: error.message }));
  return id;
};
