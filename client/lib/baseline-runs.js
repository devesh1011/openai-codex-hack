import { executeBaselineRun, openEvidenceStore } from "../baseline-run.js";

const runs = globalThis.__loopcheckBaselineRuns ??= new Map();
const reviews = globalThis.__loopcheckBaselineReviews ??= new Map();

export const interveneBaselineRun = (id, intervention) => {
  const resume = reviews.get(id);
  if (!resume) return false;
  reviews.delete(id);
  resume(intervention);
  return true;
};

export const getBaselineRun = async (id) => {
  if (runs.has(id)) return runs.get(id);
  const evidence = await openEvidenceStore();
  try { return evidence.readRun(id); } finally { evidence.close(); }
};

export const listBaselineRuns = async () => {
  const evidence = await openEvidenceStore();
  try { return evidence.listRuns(); } finally { evidence.close(); }
};

export const startBaselineRun = (definition) => {
  const id = crypto.randomUUID();
  const live = { id, status: "starting", terminal: null, stopReason: null, workspace: null, threadId: null, events: [] };
  runs.set(id, live);
  // ponytail: retain only the latest 50 live records; SQLite owns durable history.
  while (runs.size > 50) runs.delete(runs.keys().next().value);
  void executeBaselineRun(definition, {
    repository: process.cwd(),
    runId: id,
    requestIntervention: () => new Promise((resolve) => reviews.set(id, resolve)),
    onEvent: (event) => { live.status = event.type === "run.needsReview" ? "needs-review" : "running"; live.events.push(event); },
  }).then((run) => Object.assign(live, run)).catch((error) => Object.assign(live, { status: "completed", terminal: "run-error", stopReason: error.message }));
  return id;
};
