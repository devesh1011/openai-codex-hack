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
import { diagnoseTestCampaign, rerunTestCampaign, reviewTestCampaignHardening, startTestCampaign } from "../lib/test-campaign-runs.js";
import { diagnoseFailedTrial, reviewHardeningProposal } from "../lib/loop-hardening.js";
import { parseLoopFile, serializeLoopFile, templates, validateLoopDefinition } from "../public/model.js";
import { parseScenarioFile, serializeScenarioFile } from "../lib/scenario-files.js";

const execFile = promisify(execFileCallback);
const waitForCampaign = async (evidence, id) => {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const campaign = evidence.readCampaign(id);
    if (campaign?.status === "completed") return campaign;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("Test Campaign did not complete.");
};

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

test("failed trials produce restricted reviewable hardening and acceptance requires a fresh campaign", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "loopcheck-hardening-"));
  const evidence = await openEvidenceStore(path.join(root, "history.sqlite"));
  t.after(async () => { evidence.close(); await rm(root, { recursive: true, force: true }); });
  const definition = structuredClone(templates["fix-until-tests-pass"]);
  const scenario = { version: 1, name: "Hardening", proofNodeId: "proof", injection: "always-fail", trials: 1, expectation: { terminal: "success", stopReason: "proof.pass", maxIterations: 2, maxTokens: 100 } };
  const definitions = [];
  const run = async (loop, options) => {
    definitions.push(structuredClone(loop));
    const injected = Boolean(options.proofInjection);
    return { id: options.runId, status: "completed", terminal: injected ? "safe-stop" : "success", stopReason: injected ? "repeated-proof-fingerprint" : "proof.pass", iterations: injected ? 2 : 1, tokens: 10, elapsedMs: 1, assisted: false, events: [{ sequence: 1, type: "proof.completed", pass: !injected }, { sequence: 2, type: "nonconvergence.detected", reason: "repeated-proof-fingerprint" }] };
  };
  const id = await startTestCampaign(definition, scenario, { evidence, run });
  await waitForCampaign(evidence, id);
  const proposed = structuredClone(definition);
  proposed.nodes.find((node) => node.type === "agent").config.prompt = "Use the failing proof evidence before retrying.";
  const diagnose = async (payload) => {
    assert.deepEqual(Object.keys(payload).sort(), ["capturedRunEvidence", "currentLoopFile", "expectation"]);
    return { summary: "The same proof failed twice.", evidenceEventSequences: [1, 2], recommendation: "Ground the retry in proof evidence.", proposedLoopFile: serializeLoopFile(proposed) };
  };
  const diagnosed = await diagnoseTestCampaign(id, 0, { evidence, diagnose });
  assert.equal(diagnosed.passed, false);
  assert.equal(diagnosed.hardening.status, "pending");
  assert.match(diagnosed.hardening.proposal.diff, /^--- current\.loop\.yaml/m);

  const rejected = structuredClone(diagnosed);
  reviewHardeningProposal(rejected, "reject");
  assert.equal(rejected.hardening.status, "rejected");
  assert.equal(rejected.hardenedDefinition, undefined);

  const disallowed = structuredClone(proposed);
  disallowed.name = "Weakened loop";
  await assert.rejects(() => diagnoseFailedTrial(diagnosed, 0, { diagnose: async () => ({ summary: "Evidence.", evidenceEventSequences: [1], recommendation: "Rename it.", proposedLoopFile: serializeLoopFile(disallowed) }) }), /outside prompts/);

  const accepted = await reviewTestCampaignHardening(id, "accept", { evidence });
  assert.equal(accepted.passed, false);
  assert.equal(accepted.requiresFreshCampaign, true);
  const rerunId = await rerunTestCampaign(id, { evidence, run });
  const rerun = await waitForCampaign(evidence, rerunId);
  assert.notEqual(rerun.id, id);
  assert.equal(rerun.definition.nodes.find((node) => node.type === "agent").config.prompt, proposed.nodes.find((node) => node.type === "agent").config.prompt);
  assert.equal(definitions.at(-1).nodes.find((node) => node.type === "agent").config.prompt, proposed.nodes.find((node) => node.type === "agent").config.prompt);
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

test("campaign evidence survives restart and rerun starts complete runs in fresh workspaces", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "loopcheck-rerun-"));
  const repository = path.join(root, "repository");
  await execFile("git", ["init", repository]);
  await execFile("git", ["config", "user.email", "loopcheck@example.test"], { cwd: repository });
  await execFile("git", ["config", "user.name", "Loopcheck Test"], { cwd: repository });
  await writeFile(path.join(repository, "README.md"), "clean fixture\n");
  await execFile("git", ["add", "README.md"], { cwd: repository });
  await execFile("git", ["commit", "-m", "fixture"], { cwd: repository });
  const historyFile = path.join(root, "history.sqlite");
  let evidence = await openEvidenceStore(historyFile);
  t.after(async () => { evidence.close(); await rm(root, { recursive: true, force: true }); });

  const definition = structuredClone(templates["fix-until-tests-pass"]);
  definition.nodes.find((node) => node.type === "proof").config.command = 'node -e "console.log(\'raw proof\')"';
  definition.bounds.iterations = 3;
  const scenario = { version: 1, name: "Persistent failure rerun", proofNodeId: "proof", injection: "always-fail", trials: 1, expectation: { terminal: "safe-stop", stopReason: "repeated-proof-fingerprint", maxIterations: 2, maxTokens: 100 } };
  const run = (loop, options) => executeBaselineRun(loop, { ...options, repository, evidence, worktreeRoot: path.join(root, "runs"), codex: createFakeCodexAdapter({ message: "complete message", tokens: 7 }) });
  const originalStatus = (await execFile("git", ["status", "--porcelain"], { cwd: repository })).stdout;
  const firstId = await startTestCampaign(definition, scenario, { evidence, run });
  const first = await waitForCampaign(evidence, firstId);
  evidence.close();

  evidence = await openEvidenceStore(historyFile);
  const stored = evidence.readCampaign(firstId);
  assert.equal(stored.scenarioDefinition.name, scenario.name);
  assert.ok(stored.scenario.trials[0].events.some((event) => event.type === "proof.observed" && event.stdout.includes("raw proof") && event.normalizedOutput.includes("raw proof")));
  assert.ok(stored.scenario.trials[0].events.some((event) => event.type === "repository.fingerprint"));
  assert.ok(stored.scenario.trials[0].events.some((event) => event.type === "transition"));

  const rerunId = await rerunTestCampaign(firstId, { evidence, run });
  const rerun = await waitForCampaign(evidence, rerunId);
  const firstRuns = [first.baseline, ...first.scenario.trials];
  const rerunRuns = [rerun.baseline, ...rerun.scenario.trials];
  assert.notEqual(rerunId, firstId);
  assert.equal(new Set([...firstRuns, ...rerunRuns].map((item) => item.id)).size, firstRuns.length + rerunRuns.length);
  assert.equal(new Set([...firstRuns, ...rerunRuns].map((item) => item.workspace)).size, firstRuns.length + rerunRuns.length);
  assert.ok(rerunRuns.every((item) => item.events.some((event) => event.type === "node.started" && event.nodeId === "start")));
  assert.equal((await execFile("git", ["status", "--porcelain"], { cwd: repository })).stdout, originalStatus);
});

test("Judge payloads stay bounded and Approval makes campaign runs Assisted", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "loopcheck-judge-"));
  const repository = path.join(root, "repository");
  await execFile("git", ["init", repository]);
  await execFile("git", ["config", "user.email", "loopcheck@example.test"], { cwd: repository });
  await execFile("git", ["config", "user.name", "Loopcheck Test"], { cwd: repository });
  await writeFile(path.join(repository, "README.md"), "allowed context\n");
  await writeFile(path.join(repository, "SECRET.md"), "must not leave workspace\n");
  await execFile("git", ["add", "."], { cwd: repository });
  await execFile("git", ["commit", "-m", "fixture"], { cwd: repository });
  const evidence = await openEvidenceStore(path.join(root, "history.sqlite"));
  t.after(async () => { evidence.close(); await rm(root, { recursive: true, force: true }); });

  const definition = structuredClone(templates["implement-review-retry"]);
  definition.nodes.find((node) => node.type === "proof").config.command = 'node -e "process.exit(1)"';
  definition.nodes.find((node) => node.type === "judge").config = {
    rubric: "Approve when the named evidence demonstrates semantic completion.",
    diffs: ["workspace"],
    proofResults: ["proof"],
    files: ["README.md"],
    threshold: 0.8,
  };
  const autonomous = structuredClone(definition);
  autonomous.edges.find((edge) => edge.id === "route-approval").to = "success";
  assert.match(validateLoopDefinition(autonomous).errors.join("\n"), /Success.*Proof Result or Approval/i);
  const scenario = parseScenarioFile(serializeScenarioFile({
    version: 1,
    name: "Assisted semantic completion",
    proofNodeId: "proof",
    injection: "always-fail",
    trials: 1,
    expectation: { terminal: "success", stopReason: "approval.accepted", maxIterations: 1, maxTokens: 100 },
  }));
  await assert.rejects(executeTestCampaign(autonomous, scenario, {
    run: (loop, options) => executeBaselineRun(loop, { ...options, repository, evidence, codex: createFakeCodexAdapter(), worktreeRoot: path.join(root, "autonomous") }),
  }), /Success.*Proof Result or Approval/i);

  const payloads = [];
  let judgeCalls = 0;
  const judge = async (payload) => {
    payloads.push(payload);
    judgeCalls += 1;
    return { score: 0.95, evidence: [`The selected evidence satisfies the rubric at 2026-07-14T08:00:0${judgeCalls}Z.`], confidence: 0.9 };
  };
  const paused = await executeBaselineRun(definition, {
    repository, evidence, judge, codex: createFakeCodexAdapter(), worktreeRoot: path.join(root, "paused"),
    requestIntervention: async (review) => review.kind === "judge-preview" ? { kind: "judge-preview" } : null,
  });
  assert.equal(paused.status, "needs-review");
  assert.equal(paused.terminal, null);
  assert.equal(paused.stopReason, "approval-required");
  assert.deepEqual(Object.keys(payloads[0]).sort(), ["diffs", "files", "proofResults", "rubric"]);
  assert.deepEqual(Object.keys(payloads[0].diffs), ["workspace"]);
  assert.deepEqual(Object.keys(payloads[0].proofResults), ["proof"]);
  assert.deepEqual(payloads[0].files, { "README.md": "allowed context\n" });
  assert.doesNotMatch(JSON.stringify(payloads[0]), /must not leave workspace/);
  assert.match(paused.events.find((event) => event.type === "judgment.completed").fingerprint, /^[a-f0-9]{64}$/);
  assert.deepEqual(paused.events.find((event) => event.type === "judge.payload.preview").payload, payloads[0]);
  assert.ok(paused.events.findIndex((event) => event.type === "judge.execution.confirmed") < paused.events.findIndex((event) => event.type === "judgment.completed"));

  const advisory = await executeTestCampaign(definition, scenario, {
    run: (loop, options) => executeBaselineRun(loop, {
      ...options, repository, evidence, judge: async () => ({ score: 0.2, evidence: ["Rubric not met."], confidence: 0.9 }), codex: createFakeCodexAdapter(), worktreeRoot: path.join(root, "advisory"),
      requestIntervention: async () => ({ kind: "judge-preview" }),
    }),
  });
  assert.equal(advisory.baseline.terminal, "safe-stop");
  assert.equal(advisory.baseline.stopReason, "repeated-proof-fingerprint");
  assert.equal(advisory.scenario.trials[0].events.some((event) => event.type === "approval.requested"), false);

  const rejected = await executeBaselineRun(definition, {
    repository, evidence, judge, codex: createFakeCodexAdapter(), worktreeRoot: path.join(root, "rejected"),
    requestIntervention: async (review) => review.kind === "judge-preview" ? { kind: "judge-preview" } : { kind: "approval", accepted: false },
  });
  assert.equal(rejected.terminal, "safe-stop");
  assert.equal(rejected.assisted, true);

  const campaign = await executeTestCampaign(definition, scenario, {
    run: (loop, options) => executeBaselineRun(loop, {
      ...options, repository, evidence, judge, requestIntervention: async (review) => review.kind === "judge-preview" ? { kind: "judge-preview" } : { kind: "approval", accepted: true },
      codex: createFakeCodexAdapter({ tokens: 10 }), worktreeRoot: path.join(root, "approved"),
    }),
  });
  assert.equal(campaign.baseline.terminal, "success");
  assert.equal(campaign.baseline.stopReason, "approval.accepted");
  assert.equal(campaign.baseline.assisted, true);
  assert.equal(campaign.scenario.trials[0].expectationPassed, false);
  assert.equal(campaign.passed, false);
  const judgmentFingerprints = [paused, rejected, campaign.baseline, ...campaign.scenario.trials].map((run) => run.events.find((event) => event.type === "judgment.completed").fingerprint);
  assert.equal(new Set(judgmentFingerprints).size, 1);
});
