import assert from "node:assert/strict";
import { execFile as execFileCallback } from "node:child_process";
import { access, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import test from "node:test";

import { createFakeCodexAdapter, executeBaselineRun, openEvidenceStore } from "../baseline-run.ts";
import { parseLoopFile, serializeLoopFile, templates } from "../lib/model.ts";
import { createLoopcheckServer } from "../server.ts";

const execFile = promisify(execFileCallback);

const createRepository = async () => {
  const root = await mkdtemp(path.join(tmpdir(), "loopcheck-baseline-"));
  const repository = path.join(root, "repository");
  await execFile("git", ["init", repository]);
  await execFile("git", ["config", "user.email", "loopcheck@example.test"], { cwd: repository });
  await execFile("git", ["config", "user.name", "Loopcheck Test"], { cwd: repository });
  await writeFile(path.join(repository, "README.md"), "baseline fixture\n");
  await execFile("git", ["add", "README.md"], { cwd: repository });
  await execFile("git", ["commit", "-m", "fixture"], { cwd: repository });
  return { root, repository };
};

const definitionWithProof = (command, iterations = 2, scorePattern = "") => {
  const definition = structuredClone(templates["fix-until-tests-pass"]);
  definition.bounds.iterations = iterations;
  definition.nodes.find((node) => node.type === "proof").config = { command, scorePattern };
  return parseLoopFile(serializeLoopFile(definition));
};

const optimizeDefinition = (command) => {
  const definition = structuredClone(templates["optimize-until-score"]);
  definition.bounds.iterations = 4;
  definition.nodes.find((node) => node.type === "proof").config.command = command;
  return parseLoopFile(serializeLoopFile(definition));
};

const pause = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

test("Baseline Run succeeds in an isolated Run Workspace and records evidence", async (t) => {
  const { root, repository } = await createRepository();
  const evidence = await openEvidenceStore(path.join(root, "history.sqlite"));
  const codex = createFakeCodexAdapter({ message: "Authentication fix prepared.", tokens: 42 });
  // Assigned after teardown registration so failed setup still closes shared resources.
  // eslint-disable-next-line prefer-const
  let run;
  t.after(async () => {
    if (run?.workspace) await execFile("git", ["worktree", "remove", "--force", run.workspace], { cwd: repository });
    evidence.close();
    await rm(root, { recursive: true, force: true });
  });

  run = await executeBaselineRun(definitionWithProof('node -e "const fs=require(\'node:fs\');fs.appendFileSync(\'README.md\', \'\\nevidence\\n\');fs.writeFileSync(\'untracked.txt\', \'untracked\\n\')"', 2, "score: (\\d+)"), {
    repository,
    worktreeRoot: path.join(root, "runs"),
    evidence,
    codex,
    keepWorkspace: true,
  });

  assert.equal(run.terminal, "success");
  assert.equal(run.stopReason, "proof.pass");
  assert.equal(codex.threadIds.length, 1);
  assert.match((await execFile("git", ["status", "--porcelain"], { cwd: repository })).stdout, /^$/);
  assert.equal((await execFile("git", ["rev-parse", "--show-toplevel"], { cwd: run.workspace })).stdout.trim(), await realpath(run.workspace));

  const stored = evidence.readRun(run.id);
  assert.equal(stored.terminal, "success");
  assert.ok(stored.events.some((event) => event.type === "agent.started" && event.prompt === "Fix the failing authentication test."));
  assert.ok(stored.events.some((event) => event.type === "proof.completed" && event.pass));
  assert.ok(stored.events.some((event) => event.type === "agent.message" && event.text === "Authentication fix prepared."));
  assert.ok(stored.events.some((event) => event.type === "workspace.diff" && event.diff.includes("evidence") && event.diff.includes("untracked.txt")));
  assert.ok(stored.events.some((event) => event.type === "run.usage" && event.iterations === 1 && event.tokens === 42 && event.elapsedMs >= 0));
});

test("a nested project runs from the same path inside its Run Workspace", async (t) => {
  const { root, repository } = await createRepository();
  const project = path.join(repository, "client");
  await mkdir(project);
  await writeFile(path.join(project, "project.txt"), "nested project\n");
  await execFile("git", ["add", "client/project.txt"], { cwd: repository });
  await execFile("git", ["commit", "-m", "nested project"], { cwd: repository });
  const evidence = await openEvidenceStore(path.join(root, "history.sqlite"));
  t.after(async () => { evidence.close(); await rm(root, { recursive: true, force: true }); });

  const run = await executeBaselineRun(definitionWithProof('node -e "process.exit(require(\'node:fs\').existsSync(\'project.txt\') ? 0 : 1)"'), {
    repository: project, worktreeRoot: path.join(root, "runs"), evidence, codex: createFakeCodexAdapter(),
  });

  assert.equal(run.terminal, "success");
  assert.equal(path.basename(run.workspace), "client");
});

test("a failed Baseline Run reuses its Codex thread then reaches Safe Stop", async (t) => {
  const { root, repository } = await createRepository();
  const evidence = await openEvidenceStore(path.join(root, "history.sqlite"));
  const codex = createFakeCodexAdapter({ message: "Retrying." });
  // Assigned after teardown registration so failed setup still closes shared resources.
  // eslint-disable-next-line prefer-const
  let run;
  t.after(async () => {
    if (run?.workspace) await execFile("git", ["worktree", "remove", "--force", run.workspace], { cwd: repository });
    evidence.close();
    await rm(root, { recursive: true, force: true });
  });

  run = await executeBaselineRun(definitionWithProof('node -e "console.error(\'failed 2026-07-14T08:00:00Z in 12ms at /tmp/proof\');process.exit(1)"'), {
    repository,
    worktreeRoot: path.join(root, "runs"),
    evidence,
    codex,
    keepWorkspace: true,
  });

  assert.equal(run.terminal, "safe-stop");
  assert.equal(run.stopReason, "repeated-proof-fingerprint");
  assert.equal(codex.threadIds.length, 1);
  assert.equal(codex.turns.length, 2);
  assert.equal(codex.turns[0].threadId, codex.turns[1].threadId);
  assert.match(codex.turns[1].prompt, /Latest Effective Proof Result/);
  assert.match(codex.turns[1].prompt, /"pass":false/);
  const proofs = evidence.readRun(run.id).events.filter((event) => event.type === "proof.completed");
  assert.equal(proofs.length, 2);
  assert.match(proofs[0].stderr, /2026-07-14/);
  assert.match(proofs[0].normalizedOutput, /<timestamp>.*<duration>.*<tmp>/);
  assert.ok(evidence.readRun(run.id).events.some((event) => event.type === "node.completed" && event.nodeType === "safe-stop"));
});

test("a Proof Step stores an optional scalar score alongside passing proof", async (t) => {
  const { root, repository } = await createRepository();
  const evidence = await openEvidenceStore(path.join(root, "history.sqlite"));
  const codex = createFakeCodexAdapter();
  t.after(async () => { evidence.close(); await rm(root, { recursive: true, force: true }); });

  const run = await executeBaselineRun(definitionWithProof('node -e "console.log(\'score: 42\')"', 2, "score: (\\d+)"), {
    repository,
    worktreeRoot: path.join(root, "runs"),
    evidence,
    codex,
  });

  assert.equal(run.terminal, "success");
  assert.equal(evidence.readRun(run.id).events.find((event) => event.type === "proof.completed").score, 42);
});

test("an improved score routes to Success after the first measurement", async (t) => {
  const { root, repository } = await createRepository();
  const evidence = await openEvidenceStore(path.join(root, "history.sqlite"));
  t.after(async () => { evidence.close(); await rm(root, { recursive: true, force: true }); });
  const command = 'node -e "const fs=require(\'node:fs\');const n=Number(fs.existsSync(\'.score\')?fs.readFileSync(\'.score\'):0)+10;fs.writeFileSync(\'.score\', String(n));console.log(\'score: \'+n)"';

  const run = await executeBaselineRun(optimizeDefinition(command), {
    repository, worktreeRoot: path.join(root, "runs"), evidence, codex: createFakeCodexAdapter(),
  });

  assert.equal(run.terminal, "success");
  assert.equal(run.iterations, 2);
});

test("token and repository-oscillation detectors stop safely", async (t) => {
  const { root, repository } = await createRepository();
  const evidence = await openEvidenceStore(path.join(root, "history.sqlite"));
  t.after(async () => { evidence.close(); await rm(root, { recursive: true, force: true }); });
  const tokenDefinition = definitionWithProof('node -e "process.exit(0)"');
  tokenDefinition.bounds.tokens = 1;
  const tokenRun = await executeBaselineRun(tokenDefinition, {
    repository, worktreeRoot: path.join(root, "token-runs"), evidence, codex: createFakeCodexAdapter({ tokens: 2 }),
  });
  assert.equal(tokenRun.stopReason, "token-bound");
  const wallDefinition = definitionWithProof('node -e "Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20)"');
  wallDefinition.bounds.wallClockSeconds = .001;
  const wallRun = await executeBaselineRun(wallDefinition, {
    repository, worktreeRoot: path.join(root, "wall-runs"), evidence, codex: createFakeCodexAdapter(),
  });
  assert.equal(wallRun.stopReason, "wall-clock-bound");

  let workspace; let turn = 0;
  const codex = {
    async start({ cwd }) { workspace = cwd; return "oscillation-thread"; },
    async turn() { await writeFile(path.join(workspace, "README.md"), turn++ % 2 ? "B\n" : "A\n"); return { messages: [] }; },
    close() {},
  };
  const oscillating = await executeBaselineRun(definitionWithProof('node -e "console.error(process.hrtime.bigint().toString());process.exit(1)"', 5), {
    repository, worktreeRoot: path.join(root, "oscillation-runs"), evidence, codex,
  });
  assert.equal(oscillating.stopReason, "repository-oscillation");
});

test("new failure states reach the iteration bound while runtime faults produce Run Error", async (t) => {
  const { root, repository } = await createRepository();
  const evidence = await openEvidenceStore(path.join(root, "history.sqlite"));
  t.after(async () => { evidence.close(); await rm(root, { recursive: true, force: true }); });

  const bounded = await executeBaselineRun(definitionWithProof('node -e "console.error(crypto.randomUUID());process.exit(1)"', 2), {
    repository, worktreeRoot: path.join(root, "bounded-runs"), evidence, codex: createFakeCodexAdapter(),
  });
  assert.equal(bounded.terminal, "safe-stop");
  assert.equal(bounded.stopReason, "iteration-bound");
  assert.equal(bounded.events.filter((event) => event.type === "proof.completed").length, 2);
  assert.equal(bounded.events.some((event) => event.type === "nonconvergence.detected"), false);

  const failed = await executeBaselineRun(definitionWithProof('node -e "process.exit(0)"'), {
    repository,
    worktreeRoot: path.join(root, "error-runs"),
    evidence,
    codex: { async start() { throw new Error("Codex unavailable."); }, close() {} },
  });
  assert.equal(failed.terminal, "run-error");
  assert.equal(failed.stopReason, "Codex unavailable.");
});

test("a live Codex turn is interrupted when its token bound is reached", async (t) => {
  const { root, repository } = await createRepository();
  const evidence = await openEvidenceStore(path.join(root, "history.sqlite"));
  t.after(async () => { evidence.close(); await rm(root, { recursive: true, force: true }); });
  let release;
  let interrupts = 0;
  const codex = {
    async start() { return "bounded-thread"; },
    async turn({ onEvent }) {
      const interrupted = new Promise((resolve) => release = resolve);
      onEvent({ method: "thread/tokenUsage/updated", params: { tokenUsage: { total: { totalTokens: 2 } } } });
      await Promise.race([interrupted, pause(200).then(() => { throw new Error("Turn was not interrupted."); })]);
      return { messages: [] };
    },
    async interrupt() { interrupts += 1; release(); },
    close() {},
  };
  const definition = definitionWithProof('node -e "process.exit(0)"');
  definition.bounds.tokens = 1;

  const run = await executeBaselineRun(definition, { repository, worktreeRoot: path.join(root, "runs"), evidence, codex });

  assert.equal(run.terminal, "safe-stop");
  assert.equal(run.stopReason, "token-bound");
  assert.equal(interrupts, 1);
});

test("a live Codex turn is interrupted when its wall-clock bound is reached", async (t) => {
  const { root, repository } = await createRepository();
  const evidence = await openEvidenceStore(path.join(root, "history.sqlite"));
  t.after(async () => { evidence.close(); await rm(root, { recursive: true, force: true }); });
  let release;
  let interrupts = 0;
  const codex = {
    async start() { return "timed-thread"; },
    async turn() {
      await Promise.race([new Promise((resolve) => release = resolve), pause(500).then(() => { throw new Error("Turn was not interrupted."); })]);
      return { messages: [] };
    },
    async interrupt() { interrupts += 1; release(); },
    close() {},
  };
  const definition = definitionWithProof('node -e "process.exit(0)"');
  definition.bounds.wallClockSeconds = 0.2;

  const run = await executeBaselineRun(definition, { repository, worktreeRoot: path.join(root, "runs"), evidence, codex });

  assert.equal(run.terminal, "safe-stop");
  assert.equal(run.stopReason, "wall-clock-bound");
  assert.equal(interrupts, 1);
});

test("a Proof Step cannot modify the active checkout", { skip: process.platform !== "darwin" }, async (t) => {
  const { root, repository } = await createRepository();
  const evidence = await openEvidenceStore(path.join(root, "history.sqlite"));
  t.after(async () => { evidence.close(); await rm(root, { recursive: true, force: true }); });
  const activeFile = path.join(repository, "escaped.txt");
  const command = `node -e 'require("node:fs").writeFileSync(process.argv[1], "no")' ${JSON.stringify(activeFile)}`;

  const run = await executeBaselineRun(definitionWithProof(command, 1), {
    repository,
    worktreeRoot: path.join(root, "runs"),
    evidence,
    codex: createFakeCodexAdapter(),
  });

  assert.equal(run.terminal, "safe-stop");
  await assert.rejects(access(activeFile));
});

test("an always-fail Proof Injection preserves observed proof and safely stops", async (t) => {
  const { root, repository } = await createRepository();
  const evidence = await openEvidenceStore(path.join(root, "history.sqlite"));
  t.after(async () => { evidence.close(); await rm(root, { recursive: true, force: true }); });
  const definition = definitionWithProof('node -e "process.exit(0)"');
  const run = await executeBaselineRun(definition, {
    repository, worktreeRoot: path.join(root, "runs"), evidence, codex: createFakeCodexAdapter(),
    proofInjection: { type: "always-fail", proofNodeId: "proof" },
  });
  const events = evidence.readRun(run.id).events;
  assert.equal(run.stopReason, "repeated-proof-fingerprint");
  assert.equal(events.find((event) => event.type === "proof.observed").pass, true);
  assert.equal(events.find((event) => event.type === "proof.effective").pass, false);
});

test("the local Baseline Run API exposes live evidence and its Terminal State", async (t) => {
  const { root, repository } = await createRepository();
  const evidence = await openEvidenceStore(path.join(root, "history.sqlite"));
  const codex = createFakeCodexAdapter();
  const server = createLoopcheckServer({
    loopDirectory: path.join(root, "loops"),
    repository,
    runBaseline: (definition, options) => executeBaselineRun(definition, { ...options, codex, evidence, worktreeRoot: path.join(root, "runs") }),
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  let run;
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    if (run?.workspace && !run.workspaceDisposed) await execFile("git", ["worktree", "remove", "--force", run.workspace], { cwd: repository });
    evidence.close();
    await rm(root, { recursive: true, force: true });
  });

  const start = await fetch(`${origin}/api/baseline-runs`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ definition: definitionWithProof('node -e "process.exit(0)"') }),
  });
  assert.equal(start.status, 202);
  const { id } = await start.json();
  for (let attempt = 0; attempt < 20; attempt += 1) {
    run = await fetch(`${origin}/api/baseline-runs/${id}`).then((response) => response.json());
    if (run.status === "completed") break;
    await pause(20);
  }
  assert.equal(run.terminal, "success");
  assert.equal(run.workspaceDisposed, true);
  assert.ok(run.events.some((event) => event.type === "run.workspace.created"));
  assert.ok(run.events.some((event) => event.type === "run.workspace.disposed"));
});
