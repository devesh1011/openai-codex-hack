import { executeBaselineRun } from "../baseline-run.js";
import { executeTestCampaign } from "./test-campaigns.js";

const campaigns = globalThis.__loopcheckTestCampaigns ??= new Map();

export const getTestCampaign = (id) => campaigns.get(id);

export const startTestCampaign = (definition, scenario) => {
  const id = crypto.randomUUID();
  const live = { id, status: "running", phase: "baseline", events: [] };
  campaigns.set(id, live);
  // ponytail: bound process memory; SQLite remains the durable evidence source.
  while (campaigns.size > 50) campaigns.delete(campaigns.keys().next().value);
  void executeTestCampaign(definition, scenario, {
    run: async (loop, options) => {
      live.phase = options.proofInjection ? "scenario" : "baseline";
      return executeBaselineRun(loop, {
        ...options,
        repository: process.cwd(),
        onEvent: (event) => live.events.push({ phase: live.phase, ...event }),
      });
    },
  }).then((campaign) => Object.assign(live, campaign)).catch((error) => Object.assign(live, { status: "completed", passed: false, error: error.message }));
  return id;
};
