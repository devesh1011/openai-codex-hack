import assert from "node:assert/strict";
import { execFile as execFileCallback } from "node:child_process";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import test from "node:test";

import { createFakeCodexAdapter, executeBaselineRun, openEvidenceStore } from "../baseline-run.js";
import { templates } from "../public/model.js";
import { createLoopcheckServer } from "../server.js";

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

const definitionWithProof = (command, iterations = 2) => {
  const definition = structuredClone(templates["fix-until-tests-pass"]);
  definition.bounds.iterations = iterations;
  definition.nodes.find((node) => node.type === "proof").config.command = command;
  return definition;
};

const pause = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

test("Baseline Run succeeds in an isolated Run Workspace and records evidence", async (t) => {
  const { root, repository } = await createRepository();
  const evidence = await openEvidenceStore(path.join(root, "history.sqlite"));
  const codex = createFakeCodexAdapter({ message: "Authentication fix prepared." });
  let run;
  t.after(async () => {
    if (run?.workspace) await execFile("git", ["worktree", "remove", "--force", run.workspace], { cwd: repository });
    evidence.close();
    await rm(root, { recursive: true, force: true });
  });

  run = await executeBaselineRun(definitionWithProof('node -e "process.exit(0)"'), {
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
  assert.ok(stored.events.some((event) => event.type === "run.usage" && event.iterations === 1));
});

test("a failed Baseline Run reuses its Codex thread then reaches Safe Stop", async (t) => {
  const { root, repository } = await createRepository();
  const evidence = await openEvidenceStore(path.join(root, "history.sqlite"));
  const codex = createFakeCodexAdapter({ message: "Retrying." });
  let run;
  t.after(async () => {
    if (run?.workspace) await execFile("git", ["worktree", "remove", "--force", run.workspace], { cwd: repository });
    evidence.close();
    await rm(root, { recursive: true, force: true });
  });

  run = await executeBaselineRun(definitionWithProof('node -e "process.exit(1)"'), {
    repository,
    worktreeRoot: path.join(root, "runs"),
    evidence,
    codex,
    keepWorkspace: true,
  });

  assert.equal(run.terminal, "safe-stop");
  assert.equal(run.stopReason, "iteration-bound");
  assert.equal(codex.threadIds.length, 1);
  assert.equal(codex.turns.length, 2);
  assert.equal(codex.turns[0].threadId, codex.turns[1].threadId);
  assert.equal(evidence.readRun(run.id).events.filter((event) => event.type === "proof.completed").length, 2);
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
