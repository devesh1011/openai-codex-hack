import { execFile as execFileCallback, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, realpath } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";

import { CodexAppServer, createFakeCodexAdapter } from "./codex-app-server.js";
import { validateLoopDefinition } from "./public/model.js";

const execFile = promisify(execFileCallback);
const defaultEvidenceFile = path.join(homedir(), ".loopcheck", "history.sqlite");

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

const seatbeltPath = (value) => value.replaceAll("\\", "\\\\").replaceAll('"', '\\"');

const proofProfile = (readablePaths, writablePaths) => [
  "(version 1)",
  "(import \"system.sb\")",
  "(allow process*)",
  "(allow file-read-metadata)",
  "(deny file-write*)",
  "(allow file-write* (literal \"/dev/null\"))",
  ...readablePaths.map((value) => `(allow file-read* (subpath \"${seatbeltPath(value)}\"))`),
  ...writablePaths.map((value) => `(allow file-write* (subpath \"${seatbeltPath(value)}\"))`),
].join(" ");

const existingPaths = async (paths) => (await Promise.all(paths.map(async (value) => {
  try { return await realpath(value); } catch { return null; }
}))).filter(Boolean);

const runProof = async (command, cwd) => {
  if (process.platform !== "darwin") throw new Error("Safe Proof Step execution currently requires macOS.");
  const gitDirectory = (await execFile("git", ["rev-parse", "--git-dir"], { cwd })).stdout.trim();
  const writablePaths = await existingPaths([cwd, path.resolve(cwd, gitDirectory)]);
  const nodePath = await realpath(process.execPath);
  const readablePaths = await existingPaths([
    ...writablePaths,
    "/bin", "/sbin", "/usr", "/System", "/Library", "/Applications", "/private/var/select",
    ...((process.env.PATH ?? "").split(path.delimiter)),
    path.dirname(path.dirname(nodePath)),
  ]);
  return await new Promise((resolve, reject) => {
    const child = spawn("/usr/bin/sandbox-exec", ["-p", proofProfile(readablePaths, writablePaths), "/bin/sh", "-c", command], { cwd });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => stdout += chunk);
    child.stderr.on("data", (chunk) => stderr += chunk);
    child.on("error", reject);
    child.on("close", (exitCode) => resolve({ command, stdout, stderr, exitCode, pass: exitCode === 0 }));
  });
};

const fingerprint = (value) => createHash("sha256").update(value).digest("hex");

const normalizeProofOutput = (output, masks = []) => {
  let normalized = output
    .replace(/\u001B\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/\b\d{4}-\d{2}-\d{2}[T ][\d:.+-]+(?:Z)?\b/g, "<timestamp>")
    .replace(/\b\d+(?:\.\d+)?(?:ms|s|m|h)\b/g, "<duration>")
    .replace(/\/(?:private\/)?tmp\/[^\s:]+/g, "<tmp>");
  for (const pattern of masks) normalized = normalized.replace(new RegExp(pattern, "g"), "<masked>");
  return normalized;
};

const matches = (when, context) => {
  if (when === "always") return true;
  if (when === "proof.pass") return context.proof?.pass === true;
  if (when === "proof.fail") return context.proof?.pass === false;
  if (when === "score.improved") return context.scoreImproved;
  if (when === "bounds.exceeded") return context.bounds.exceeded;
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

const latestProofPrompt = (prompt, proof) => {
  if (!proof) return prompt;
  const { command, stdout, stderr, exitCode, pass, score } = proof;
  return `${prompt}\n\nLatest Effective Proof Result:\n${JSON.stringify({ command, stdout, stderr, exitCode, pass, score })}`;
};

const diffOutput = async (workspace, arguments_) => {
  try {
    return (await execFile("git", arguments_, { cwd: workspace })).stdout;
  } catch (error) {
    if (error.code === 1) return error.stdout;
    throw error;
  }
};

const repositoryFingerprint = async (workspace) => {
  const [tracked, untracked] = await Promise.all([
    diffOutput(workspace, ["diff", "HEAD", "--binary", "--no-ext-diff"]),
    execFile("git", ["ls-files", "--others", "--exclude-standard", "-z"], { cwd: workspace }),
  ]);
  const files = untracked.stdout.split("\0").filter(Boolean).sort();
  const hash = createHash("sha256").update(tracked);
  for (const file of files) hash.update(`\0${file}\0`).update(await readFile(path.join(workspace, file)));
  return hash.digest("hex");
};

const oscillates = (fingerprints) => fingerprints.length >= 4
  && fingerprints.at(-1) === fingerprints.at(-3)
  && fingerprints.at(-2) === fingerprints.at(-4)
  && fingerprints.at(-1) !== fingerprints.at(-2);

const injectedProof = (observed, injection, attempt) => {
  if (!injection) return observed;
  if (injection.type === "fail-N-then-pass" && attempt > injection.failureCount) return observed;
  const fingerprint = injection.type === "alternating-fingerprint"
    ? `injected:alternating:${attempt % 2 ? "a" : "b"}`
    : injection.type === "fail-N-then-pass" ? `injected:transient:${attempt}` : `injected:${injection.type}`;
  return { ...observed, pass: false, exitCode: 1, injected: true, fingerprint };
};

const workspaceDiff = async (workspace) => {
  const [working, staged, untracked] = await Promise.all([
    diffOutput(workspace, ["diff", "--binary", "--no-ext-diff"]),
    diffOutput(workspace, ["diff", "--cached", "--binary", "--no-ext-diff"]),
    execFile("git", ["ls-files", "--others", "--exclude-standard", "-z"], { cwd: workspace }),
  ]);
  const newFiles = await Promise.all(untracked.stdout.split("\0").filter(Boolean).map((file) => diffOutput(workspace, ["diff", "--no-index", "--binary", "--", "/dev/null", file])));
  return [staged, working, ...newFiles].join("");
};

export const executeBaselineRun = async (definition, {
  repository,
  worktreeRoot = path.join(tmpdir(), "loopcheck-runs"),
  evidence,
  codex = new CodexAppServer(),
  runId = crypto.randomUUID(),
  keepWorkspace = false,
  proofInjection,
  onEvent = () => {},
} = {}) => {
  const validation = validateLoopDefinition(definition);
  if (validation.errors.length) throw new Error(validation.errors.join(" "));
  const ownsEvidence = !evidence;
  const store = evidence ?? await openEvidenceStore(defaultEvidenceFile);
  const startedAtMs = Date.now();
  const run = { id: runId, status: "running", terminal: null, stopReason: null, workspace: null, workspaceDisposed: false, threadId: null, iterations: 0, tokens: 0, elapsedMs: 0, startedAt: new Date().toISOString(), completedAt: null, events: [] };
  const emit = (type, payload = {}) => {
    const event = { sequence: run.events.length + 1, at: new Date().toISOString(), type, ...payload };
    run.events.push(event);
    store.append(run.id, event);
    onEvent(event);
  };
  const finish = async (terminal, stopReason) => {
    run.status = "completed";
    run.terminal = terminal;
    run.stopReason = stopReason;
    run.elapsedMs = Date.now() - startedAtMs;
    run.completedAt = new Date().toISOString();
    if (run.workspace) {
      try {
        const diff = await workspaceDiff(run.workspace);
        emit("workspace.diff", { diff });
      } catch (error) {
        emit("workspace.diff.unavailable", { message: error.message });
      }
    }
    emit("run.usage", { iterations: run.iterations, tokens: run.tokens, elapsedMs: run.elapsedMs });
    emit("run.completed", { terminal, stopReason, threadId: run.threadId, workspace: run.workspace });
    store.complete(run);
    return run;
  };
  const safeStop = async (from, reason) => {
    emit("node.completed", { nodeId: from.id, nodeType: from.type });
    const terminal = definition.nodes.find((node) => node.type === "safe-stop");
    if (terminal) {
      emit("transition", { from: from.id, to: terminal.id, when: reason.endsWith("-bound") ? "bounds.exceeded" : "always" });
      emit("node.started", { nodeId: terminal.id, nodeType: terminal.type });
      emit("node.completed", { nodeId: terminal.id, nodeType: terminal.type });
    }
    return await finish("safe-stop", reason);
  };

  store.create(run);
  try {
    run.workspace = await workspaceFor(repository, worktreeRoot, run.id);
    emit("run.workspace.created", { workspace: run.workspace });
    const appendContext = (context, entry) => Object.freeze({ ...context, ...entry, evidence: [...context.evidence, entry] });
    let context = Object.freeze({ iteration: 0, proof: null, scoreImproved: false, bounds: { exceeded: false }, evidence: [] });
    const failedProofs = [];
    const repositoryStates = [];
    let proofAttempts = 0;
    const boundReason = (includeIterations = true) => {
      if (includeIterations && context.iteration >= definition.bounds.iterations) return "iteration-bound";
      if (run.tokens >= definition.bounds.tokens) return "token-bound";
      if (Date.now() - startedAtMs >= definition.bounds.wallClockSeconds * 1000) return "wall-clock-bound";
      return null;
    };
    let current = definition.nodes.find((node) => node.type === "start");
    while (current) {
      emit("node.started", { nodeId: current.id, nodeType: current.type });
      if (current.type === "success" || current.type === "safe-stop" || current.type === "run-error") {
        emit("node.completed", { nodeId: current.id, nodeType: current.type });
        return await finish(current.type, current.type === "success" ? "proof.pass" : "terminal-state");
      }
      if (current.type === "agent") {
        const reached = boundReason();
        if (reached) {
          context = appendContext(context, { bounds: { exceeded: true, reason: reached } });
          emit("bound.reached", { nodeId: current.id, reason: reached });
          return await safeStop(current, reached);
        }
        context = appendContext(context, { iteration: context.iteration + 1 });
        run.iterations = context.iteration;
        const prompt = latestProofPrompt(current.config.prompt, context.proof);
        emit("agent.started", { nodeId: current.id, iteration: context.iteration, prompt });
        if (!run.threadId) run.threadId = await codex.start({ cwd: run.workspace });
        const turn = await codex.turn({
          threadId: run.threadId,
          prompt,
          onEvent: (event) => {
            if (event.method === "thread/tokenUsage/updated") {
              run.tokens = event.params.tokenUsage.total.totalTokens;
              emit("run.usage", { iterations: run.iterations, tokens: run.tokens });
            } else if (event.method === "item/reasoning/summaryTextDelta") {
              emit("codex.reasoning.summary", { nodeId: current.id, text: event.params.delta });
            } else if (!event.method.startsWith("item/reasoning/")) {
              emit("codex.event", { nodeId: current.id, event });
            }
          },
        });
        for (const text of turn.messages) emit("agent.message", { nodeId: current.id, text });
        const state = await repositoryFingerprint(run.workspace);
        repositoryStates.push(state);
        emit("repository.fingerprint", { nodeId: current.id, fingerprint: state });
        const reachedAfterTurn = boundReason(false);
        if (reachedAfterTurn) {
          context = appendContext(context, { bounds: { exceeded: true, reason: reachedAfterTurn } });
          emit("bound.reached", { nodeId: current.id, reason: reachedAfterTurn });
          return await safeStop(current, reachedAfterTurn);
        }
        if (oscillates(repositoryStates)) {
          emit("nonconvergence.detected", { nodeId: current.id, reason: "repository-oscillation", fingerprint: state });
          return await safeStop(current, "repository-oscillation");
        }
      }
      if (current.type === "proof") {
        const observed = await runProof(current.config.command, run.workspace);
        if (current.config.scorePattern) {
          const match = new RegExp(current.config.scorePattern).exec(`${observed.stdout}${observed.stderr}`);
          observed.score = match ? Number(match[1]) : null;
        }
        observed.normalizedOutput = normalizeProofOutput(`${observed.stdout}${observed.stderr}`, current.config.normalizationPatterns ?? []);
        observed.fingerprint = fingerprint(observed.normalizedOutput);
        emit("proof.observed", { nodeId: current.id, ...observed });
        proofAttempts += 1;
        const proof = injectedProof(observed, proofInjection?.proofNodeId === current.id ? proofInjection : null, proofAttempts);
        const previousScore = context.proof?.score;
        const direction = current.config.scoreDirection ?? "higher";
        const scoreImproved = Number.isFinite(proof.score) && Number.isFinite(previousScore)
          && (direction === "lower" ? proof.score < previousScore : proof.score > previousScore);
        context = appendContext(context, { proof, scoreImproved });
        if (proof.injected) emit("proof.effective", { nodeId: current.id, ...proof });
        emit("proof.completed", { nodeId: current.id, ...proof });
        if (!proof.pass) failedProofs.push(proof.fingerprint);
        if (!proof.pass && failedProofs.at(-1) === failedProofs.at(-2)) {
          emit("nonconvergence.detected", { nodeId: current.id, reason: "repeated-proof-fingerprint", fingerprint: proof.fingerprint });
          return await safeStop(current, "repeated-proof-fingerprint");
        }
        if (!proof.pass && oscillates(failedProofs)) {
          emit("nonconvergence.detected", { nodeId: current.id, reason: "proof-oscillation", fingerprint: proof.fingerprint });
          return await safeStop(current, "proof-oscillation");
        }
        const reachedAfterProof = boundReason(false);
        if (reachedAfterProof) {
          context = appendContext(context, { bounds: { exceeded: true, reason: reachedAfterProof } });
          emit("bound.reached", { nodeId: current.id, reason: reachedAfterProof });
          return await safeStop(current, reachedAfterProof);
        }
      }
      if (!["start", "agent", "proof", "decision"].includes(current.type)) throw new Error(`${current.type} execution is not available in this Baseline Run.`);
      emit("node.completed", { nodeId: current.id, nodeType: current.type });
      current = nextNode(definition, current, context, emit);
    }
    throw new Error("Loop Definition has no Start node.");
  } catch (error) {
    return await finish("run-error", error.message);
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
