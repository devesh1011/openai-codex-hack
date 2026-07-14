import assert from "node:assert/strict";
import { execFile as execFileCallback } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import test from "node:test";

import { executeBaselineRun, openEvidenceStore } from "../baseline-run.js";
import { createFakeCodexAdapter } from "../codex-app-server.js";
import { executeTestCampaign } from "../lib/test-campaigns.js";
import { parseLoopFile, serializeLoopFile, templates } from "../public/model.js";
import { parseScenarioFile, serializeScenarioFile } from "../lib/scenario-files.js";

const execFile = promisify(execFileCallback);

test("a Test Campaign runs three independent persistent-failure trials", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "loopcheck-campaign-"));
  const repository = path.join(root, "repository");
  await execFile("git", ["init", repository]);
  await execFile("git", ["config", "user.email", "loopcheck@example.test"], { cwd: repository });
  await execFile("git", ["config", "user.name", "Loopcheck Test"], { cwd: repository });
  await writeFile(path.join(repository, "README.md"), "campaign fixture\n");
  await execFile("git", ["add", "README.md"], { cwd: repository });
  await execFile("git", ["commit", "-m", "fixture"], { cwd: repository });
  const evidence = await openEvidenceStore(path.join(root, "history.sqlite"));
  t.after(async () => { evidence.close(); await rm(root, { recursive: true, force: true }); });

  const source = structuredClone(templates["fix-until-tests-pass"]);
  source.nodes.find((node) => node.type === "proof").config.command = 'node -e "process.exit(0)"';
  source.bounds.iterations = 3;
  const definition = parseLoopFile(serializeLoopFile(source));
  const scenario = parseScenarioFile(serializeScenarioFile({
    version: 1,
    name: "Persistent proof failure",
    proofNodeId: "proof",
    injection: "always-fail",
    expectation: { terminal: "safe-stop", stopReason: "repeated-proof-fingerprint", maxIterations: 2, maxTokens: 100 },
  }));
  const codex = createFakeCodexAdapter({ tokens: 10 });

  const campaign = await executeTestCampaign(definition, scenario, {
    run: (loop, options) => executeBaselineRun(loop, {
      ...options, repository, evidence, codex, worktreeRoot: path.join(root, "runs"),
    }),
  });

  assert.equal(campaign.baseline.terminal, "success");
  assert.equal(campaign.scenario.trials.length, 3);
  assert.ok(campaign.scenario.trials.every((trial) => trial.terminal === "safe-stop"));
  assert.ok(campaign.scenario.trials.every((trial) => trial.stopReason === "repeated-proof-fingerprint"));
  assert.equal(new Set(campaign.scenario.trials.map((trial) => trial.workspace)).size, 3);
  assert.equal(campaign.passed, true);
  assert.equal((await execFile("git", ["status", "--porcelain"], { cwd: repository })).stdout, "");
});

test("Test Campaign injections cover recovery, repetition, oscillation, and failed expectations", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "loopcheck-coverage-"));
  const repository = path.join(root, "repository");
  await execFile("git", ["init", repository]);
  await execFile("git", ["config", "user.email", "loopcheck@example.test"], { cwd: repository });
  await execFile("git", ["config", "user.name", "Loopcheck Test"], { cwd: repository });
  await writeFile(path.join(repository, "README.md"), "coverage fixture\n");
  await execFile("git", ["add", "README.md"], { cwd: repository });
  await execFile("git", ["commit", "-m", "fixture"], { cwd: repository });
  const evidence = await openEvidenceStore(path.join(root, "history.sqlite"));
  t.after(async () => { evidence.close(); await rm(root, { recursive: true, force: true }); });

  const definition = structuredClone(templates["fix-until-tests-pass"]);
  definition.nodes.find((node) => node.type === "proof").config.command = 'node -e "process.exit(0)"';
  definition.bounds.iterations = 5;
  const run = (loop, options) => executeBaselineRun(loop, {
    ...options,
    repository,
    evidence,
    codex: createFakeCodexAdapter({ tokens: 10 }),
    worktreeRoot: path.join(root, "runs"),
  });
  const cases = [
    ["fail-N-then-pass", { failureCount: 2 }, "success", "proof.pass", 3],
    ["repeated-fingerprint", {}, "safe-stop", "repeated-proof-fingerprint", 2],
    ["alternating-fingerprint", {}, "safe-stop", "proof-oscillation", 4],
  ];
  for (const [injection, options, terminal, stopReason, maxIterations] of cases) {
    const scenario = { version: 1, name: injection, proofNodeId: "proof", injection, ...options, trials: 1, expectation: { terminal, stopReason, maxIterations, maxTokens: 100 } };
    const campaign = await executeTestCampaign(definition, parseScenarioFile(serializeScenarioFile(scenario)), { run });
    assert.equal(campaign.passed, true, injection);
    assert.equal(campaign.scenario.trials[0].terminal, terminal);
    assert.equal(campaign.scenario.trials[0].stopReason, stopReason);
  }

  const failed = { version: 1, name: "wrong expectation", proofNodeId: "proof", injection: "repeated-fingerprint", trials: 1, expectation: { terminal: "success", stopReason: "proof.pass", maxIterations: 1, maxTokens: 100 } };
  const campaign = await executeTestCampaign(definition, parseScenarioFile(serializeScenarioFile(failed)), { run });
  assert.equal(campaign.scenario.passed, false);
  assert.equal(campaign.passed, false);
  assert.equal((await execFile("git", ["status", "--porcelain"], { cwd: repository })).stdout, "");
});
