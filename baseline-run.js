import { execFile as execFileCallback, spawn } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";

import { CodexAppServer, createFakeCodexAdapter } from "./codex-app-server.js";
import { validateLoopDefinition } from "./public/model.js";

const execFile = promisify(execFileCallback);

class RunEvidenceStore {
  constructor(filename) {
    this.database = new DatabaseSync(filename);
    this.database.exec(`
      CREATE TABLE IF NOT EXISTS runs (
        id TEXT PRIMARY KEY,
        status TEXT NOT NULL,
        terminal TEXT,
        stop_reason TEXT,
        workspace TEXT,
        thread_id TEXT,
        started_at TEXT NOT NULL,
        completed_at TEXT
      ) STRICT;
      CREATE TABLE IF NOT EXISTS run_events (
        run_id TEXT NOT NULL,
        sequence INTEGER NOT NULL,
        event_json TEXT NOT NULL,
        PRIMARY KEY (run_id, sequence)
      ) STRICT;
    `);
  }

  create(run) {
    this.database.prepare("INSERT INTO runs (id, status, workspace, started_at) VALUES (?, ?, ?, ?)").run(run.id, run.status, run.workspace, run.startedAt);
  }

  append(runId, event) {
    this.database.prepare("INSERT INTO run_events (run_id, sequence, event_json) VALUES (?, ?, ?)").run(runId, event.sequence, JSON.stringify(event));
  }

  complete(run) {
    this.database.prepare("UPDATE runs SET status = ?, terminal = ?, stop_reason = ?, workspace = ?, thread_id = ?, completed_at = ? WHERE id = ?")
      .run(run.status, run.terminal, run.stopReason, run.workspace, run.threadId, run.completedAt, run.id);
  }

  readRun(id) {
    const run = this.database.prepare("SELECT * FROM runs WHERE id = ?").get(id);
    if (!run) return null;
    const events = this.database.prepare("SELECT event_json FROM run_events WHERE run_id = ? ORDER BY sequence").all(id).map(({ event_json }) => JSON.parse(event_json));
    return { id: run.id, status: run.status, terminal: run.terminal, stopReason: run.stop_reason, workspace: run.workspace, threadId: run.thread_id, events };
  }

  close() {
    this.database.close();
  }
}

export const openEvidenceStore = async (filename) => {
  await mkdir(path.dirname(filename), { recursive: true });
  return new RunEvidenceStore(filename);
};

const runProof = (command, cwd) => new Promise((resolve, reject) => {
  const child = spawn(command, { cwd, shell: true });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => stdout += chunk);
  child.stderr.on("data", (chunk) => stderr += chunk);
  child.on("error", reject);
  child.on("close", (exitCode) => resolve({ command, stdout, stderr, exitCode, pass: exitCode === 0 }));
});

const matches = (when, context) => {
  if (when === "always") return true;
  if (when === "proof.pass") return context.proof?.pass === true;
  if (when === "proof.fail") return context.proof?.pass === false;
  if (when === "score.improved") return context.proof?.score !== null && context.proof?.score !== undefined;
  return false;
};

const nextNode = (definition, current, context, emit) => {
  const edge = definition.edges.find((candidate) => candidate.from === current.id && matches(candidate.when ?? "always", context));
  if (!edge) throw new Error(`No structured Decision Rule matched after '${current.label}'.`);
  emit("transition", { from: current.id, to: edge.to, when: edge.when ?? "always" });
  return definition.nodes.find((node) => node.id === edge.to);
};

const workspaceFor = async (repository, worktreeRoot, runId) => {
  await mkdir(worktreeRoot, { recursive: true });
  const workspace = path.join(worktreeRoot, runId);
  await execFile("git", ["worktree", "add", "--detach", workspace, "HEAD"], { cwd: repository });
  return workspace;
};

export const executeBaselineRun = async (definition, {
  repository,
  worktreeRoot = path.join(tmpdir(), "loopcheck-runs"),
  evidence,
  codex = new CodexAppServer(),
  runId = crypto.randomUUID(),
  keepWorkspace = false,
  onEvent = () => {},
} = {}) => {
  const validation = validateLoopDefinition(definition);
  if (validation.errors.length) throw new Error(validation.errors.join(" "));
  const ownsEvidence = !evidence;
  const store = evidence ?? await openEvidenceStore(path.join(repository, ".loopcheck", "history.sqlite"));
  const run = { id: runId, status: "running", terminal: null, stopReason: null, workspace: null, workspaceDisposed: false, threadId: null, iterations: 0, tokens: 0, startedAt: new Date().toISOString(), completedAt: null, events: [] };
  const emit = (type, payload = {}) => {
    const event = { sequence: run.events.length + 1, at: new Date().toISOString(), type, ...payload };
    run.events.push(event);
    store.append(run.id, event);
    onEvent(event);
  };
  const finish = (terminal, stopReason) => {
    run.status = "completed";
    run.terminal = terminal;
    run.stopReason = stopReason;
    run.completedAt = new Date().toISOString();
    emit("run.usage", { iterations: run.iterations, tokens: run.tokens });
    emit("run.completed", { terminal, stopReason, threadId: run.threadId, workspace: run.workspace });
    store.complete(run);
    return run;
  };

  store.create(run);
  try {
    run.workspace = await workspaceFor(repository, worktreeRoot, run.id);
    emit("run.workspace.created", { workspace: run.workspace });
    const context = { iteration: 0, proof: null };
    let current = definition.nodes.find((node) => node.type === "start");
    while (current) {
      emit("node.started", { nodeId: current.id, nodeType: current.type });
      if (current.type === "success" || current.type === "safe-stop" || current.type === "run-error") {
        emit("node.completed", { nodeId: current.id, nodeType: current.type });
        return finish(current.type, current.type === "success" ? "proof.pass" : "terminal-state");
      }
      if (current.type === "agent") {
        if (context.iteration >= definition.bounds.iterations) return finish("safe-stop", "iteration-bound");
        context.iteration += 1;
        run.iterations = context.iteration;
        emit("agent.started", { nodeId: current.id, iteration: context.iteration, prompt: current.config.prompt });
        if (!run.threadId) run.threadId = await codex.start({ cwd: run.workspace });
        const turn = await codex.turn({ threadId: run.threadId, prompt: current.config.prompt, onEvent: (event) => emit("codex.event", { nodeId: current.id, event }) });
        for (const text of turn.messages) emit("agent.message", { nodeId: current.id, text });
      }
      if (current.type === "proof") {
        const proof = await runProof(current.config.command, run.workspace);
        if (current.config.scorePattern) {
          const match = new RegExp(current.config.scorePattern).exec(`${proof.stdout}${proof.stderr}`);
          proof.score = match ? Number(match[1]) : null;
        }
        context.proof = proof;
        emit("proof.completed", { nodeId: current.id, ...proof });
      }
      if (!["start", "agent", "proof", "decision"].includes(current.type)) throw new Error(`${current.type} execution is not available in this Baseline Run.`);
      emit("node.completed", { nodeId: current.id, nodeType: current.type });
      current = nextNode(definition, current, context, emit);
    }
    throw new Error("Loop Definition has no Start node.");
  } catch (error) {
    return finish("run-error", error.message);
  } finally {
    codex.close();
    if (!keepWorkspace && run.workspace) {
      try {
        await execFile("git", ["worktree", "remove", "--force", run.workspace], { cwd: repository });
        run.workspaceDisposed = true;
        emit("run.workspace.disposed", { workspace: run.workspace });
        store.complete(run);
      } catch (error) {
        emit("run.workspace.cleanupFailed", { workspace: run.workspace, message: error.message });
      }
    }
    if (ownsEvidence) store.close();
  }
};

export { createFakeCodexAdapter };
