import { executeBaselineRun } from "../baseline-run.ts";
import { validateScenario } from "./scenario-files.ts";

const satisfies = (run, expectation) => !run.assisted
  && run.terminal === expectation.terminal
  && run.stopReason === expectation.stopReason
  && run.iterations <= expectation.maxIterations
  && run.tokens <= expectation.maxTokens;

export const executeTestCampaign = async (definition, scenario, { run = executeBaselineRun, campaignId = crypto.randomUUID() }: any = {}) => {
  const validation = validateScenario(scenario);
  if (validation.errors.length) throw new Error(validation.errors.join(" "));
  if (!definition.nodes.some((node) => node.id === scenario.proofNodeId && node.type === "proof")) throw new Error(`Proof Step '${scenario.proofNodeId}' does not exist.`);
  const baseline = await run(definition, { runId: crypto.randomUUID() });
  const trials = [];
  for (let index = 0; index < (scenario.trials ?? 3); index += 1) {
    const trial = await run(definition, {
      runId: crypto.randomUUID(),
      proofInjection: { type: scenario.injection, proofNodeId: scenario.proofNodeId, failureCount: scenario.failureCount },
    });
    trials.push({ ...trial, expectationPassed: satisfies(trial, scenario.expectation) });
  }
  const scenarioPassed = trials.every((trial) => trial.expectationPassed);
  return {
    id: campaignId,
    status: "completed",
    passed: baseline.terminal === "success" && !baseline.assisted && scenarioPassed,
    baseline,
    scenario: { name: scenario.name, passed: scenarioPassed, expectation: scenario.expectation, trials },
  };
};
