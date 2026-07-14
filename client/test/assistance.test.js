import assert from "node:assert/strict";
import { execFile as execFileCallback } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import test from "node:test";

import { executeBaselineRun, openEvidenceStore } from "../baseline-run.js";
import { executeTestCampaign } from "../lib/test-campaigns.js";
import { serializeLoopFile, parseLoopFile, templates, validateLoopDefinition } from "../public/model.js";

const execFile = promisify(execFileCallback);

test("Needs Review resumes as assisted and cannot certify a campaign", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "loopcheck-assisted-"));
  const repository = path.join(root, "repository");
  await execFile("git", ["init", repository]);
  await execFile("git", ["config", "user.email", "loopcheck@example.test"], { cwd: repository });
  await execFile("git", ["config", "user.name", "Loopcheck Test"], { cwd: repository });
  await writeFile(path.join(repository, "README.md"), "assistance fixture\n");
  await execFile("git", ["add", "README.md"], { cwd: repository });
  await execFile("git", ["commit", "-m", "fixture"], { cwd: repository });
  const evidence = await openEvidenceStore(path.join(root, "history.sqlite"));
  t.after(async () => { evidence.close(); await rm(root, { recursive: true, force: true }); });

  const definition = parseLoopFile(serializeLoopFile(templates["fix-until-tests-pass"]));
  definition.nodes.find((node) => node.type === "proof").config.command = 'node -e "process.exit(0)"';
  const widened = structuredClone(definition);
  widened.permissions.networkAccess = false;
  widened.nodes.find((node) => node.type === "agent").config.permissions = { networkAccess: true };
  assert.match(validateLoopDefinition(widened).errors.join(" "), /cannot widen/);

  let pauses = 0;
  const run = (loop, options) => executeBaselineRun(loop, {
    ...options,
    repository,
    evidence,
    worktreeRoot: path.join(root, "runs"),
    codex: {
      async start() { return crypto.randomUUID(); },
      async turn() { return { messages: [], needsReview: { requestId: "review", method: "item/tool/requestUserInput", params: {} } }; },
      async resume() { return { messages: ["Resumed."] }; },
      close() {},
    },
    requestIntervention: async (_review, current) => {
      pauses += 1;
      assert.equal(current.status, "needs-review");
      return { kind: "clarification", answers: { goal: { answers: ["Continue diagnosis."] } } };
    },
  });
  const scenario = { version: 1, name: "Assisted success", proofNodeId: "proof", injection: "fail-N-then-pass", failureCount: 1, trials: 1, expectation: { terminal: "success", stopReason: "proof.pass", maxIterations: 2, maxTokens: 100 } };
  const campaign = await executeTestCampaign(definition, scenario, { run });

  assert.equal(pauses, 3);
  assert.equal(campaign.baseline.assisted, true);
  assert.equal(campaign.baseline.promotable, false);
  assert.equal(campaign.scenario.trials[0].expectationPassed, false);
  assert.equal(campaign.passed, false);
  assert.equal(campaign.baseline.events.some((event) => event.type === "run.intervention"), true);
});
