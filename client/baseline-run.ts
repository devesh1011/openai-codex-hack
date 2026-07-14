import { execFile as execFileCallback, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, realpath } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";

import { CodexAppServer, createFakeCodexAdapter } from "./codex-app-server.ts";
import { validateLoopDefinition } from "./lib/model.ts";

const execFile = promisify(execFileCallback);
const defaultEvidenceFile = path.join(homedir(), ".loopcheck", "history.sqlite");

class RunEvidenceStore {
  database: DatabaseSync;

  constructor(filename: string) {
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
      CREATE TABLE IF NOT EXISTS campaigns (
        id TEXT PRIMARY KEY,
        status TEXT NOT NULL,
        passed INTEGER,
        definition_json TEXT NOT NULL,
        scenario_json TEXT NOT NULL,
        result_json TEXT,
        started_at TEXT NOT NULL,
        completed_at TEXT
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
    const events = this.database.prepare("SELECT event_json FROM run_events WHERE run_id = ? ORDER BY sequence").all(id).map(({ event_json }) => JSON.parse(String(event_json)));
    const usage = events.filter((event) => event.type === "run.usage").at(-1) ?? {};
    const interventions = events.filter((event) => event.type === "run.intervention");
    const assisted = interventions.length > 0;
    return { id: run.id, status: run.status, terminal: run.terminal, stopReason: run.stop_reason, workspace: run.workspace, threadId: run.thread_id, startedAt: run.started_at, completedAt: run.completed_at, assisted, interventions, promotable: run.terminal === "success" && !assisted && !events.some((event) => event.type === "proof.effective"), ...usage, events };
  }

  listRuns() {
    return this.database.prepare("SELECT id, status, terminal, stop_reason, started_at, completed_at FROM runs ORDER BY started_at DESC").all()
      .map((run) => ({ id: run.id, status: run.status, terminal: run.terminal, stopReason: run.stop_reason, startedAt: run.started_at, completedAt: run.completed_at }));
  }

  createCampaign({ id, definition, scenario, startedAt }) {
    this.database.prepare("INSERT INTO campaigns (id, status, definition_json, scenario_json, started_at) VALUES (?, 'running', ?, ?, ?)")
      .run(id, JSON.stringify(definition), JSON.stringify(scenario), startedAt);
  }

  completeCampaign(campaign) {
    this.database.prepare("UPDATE campaigns SET status = ?, passed = ?, result_json = ?, completed_at = ? WHERE id = ?")
      .run(campaign.status, campaign.passed == null ? null : Number(campaign.passed), JSON.stringify(campaign), campaign.completedAt, campaign.id);
  }

  readCampaign(id) {
    const row = this.database.prepare("SELECT * FROM campaigns WHERE id = ?").get(id);
    if (!row) return null;
    return {
      ...(row.result_json ? JSON.parse(String(row.result_json)) : { id: row.id, status: row.status, passed: row.passed == null ? null : Boolean(row.passed) }),
      definition: JSON.parse(String(row.definition_json)), scenarioDefinition: JSON.parse(String(row.scenario_json)), startedAt: row.started_at, completedAt: row.completed_at,
    };
  }

  listCampaigns() {
    return this.database.prepare("SELECT id, status, passed, scenario_json, started_at, completed_at FROM campaigns ORDER BY started_at DESC").all()
      .map((row) => ({ id: row.id, status: row.status, passed: row.passed == null ? null : Boolean(row.passed), scenarioName: JSON.parse(String(row.scenario_json)).name, startedAt: row.started_at, completedAt: row.completed_at }));
  }

  close() {
    this.database.close();
  }
}

export const openEvidenceStore = async (filename = defaultEvidenceFile) => {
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
  return await new Promise<any>((resolve, reject) => {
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

const judgmentSchema = {
  type: "object",
  properties: {
    score: { type: "number", minimum: 0, maximum: 1 },
    evidence: { type: "array", items: { type: "string" } },
    confidence: { type: "number", minimum: 0, maximum: 1 },
  },
  required: ["score", "evidence", "confidence"],
  additionalProperties: false,
};

const runOpenAIJudge = async (payload) => {
  if (!process.env.OPENAI_API_KEY) throw new Error("OPENAI_API_KEY is required for Judge Steps.");
  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: { authorization: `Bearer ${process.env.OPENAI_API_KEY}`, "content-type": "application/json" },
    body: JSON.stringify({
      model: process.env.LOOPCHECK_JUDGE_MODEL ?? "gpt-5.6",
      input: [
        { role: "system", content: "Apply only the supplied rubric to only the supplied evidence. Return an advisory judgment." },
        { role: "user", content: JSON.stringify(payload) },
      ],
      text: { format: { type: "json_schema", name: "loopcheck_judgment", schema: judgmentSchema, strict: true } },
    }),
  });
  const body = await response.json();
  if (!response.ok) throw new Error(body.error?.message ?? "Judge request failed.");
  const content = body.output?.find((item) => item.type === "message")?.content?.[0];
  if (content?.type === "refusal") throw new Error(`Judge refused: ${content.refusal}`);
  if (content?.type !== "output_text") throw new Error("Judge returned no structured output.");
  return JSON.parse(content.text);
};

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
  if (when === "judgment.approved") return context.judgmentApproved;
  if (when === "approval.accepted") return context.approvalAccepted;
  if (when === "approval.rejected") return context.approvalRejected;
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
  const repositoryRoot = (await execFile("git", ["rev-parse", "--show-toplevel"], { cwd: repository })).stdout.trim();
  const workspaceRoot = path.join(worktreeRoot, runId);
  await execFile("git", ["worktree", "add", "--detach", workspaceRoot, "HEAD"], { cwd: repositoryRoot });
  return path.join(workspaceRoot, path.relative(await realpath(repositoryRoot), await realpath(repository)));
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

export const previewJudgePayload = async (config, workspace, proofs = {}) => {
  const diffCommands = {
    working: ["diff", "--binary", "--no-ext-diff"],
    staged: ["diff", "--cached", "--binary", "--no-ext-diff"],
  };
  const diffs = {};
  for (const selected of config.diffs) diffs[selected] = selected === "workspace" ? await workspaceDiff(workspace) : await diffOutput(workspace, diffCommands[selected]);
  const proofResults = Object.fromEntries(config.proofResults.map((id) => [id, proofs[id] ?? null]));
  const files = {};
  const root = await realpath(workspace);
  for (const file of config.files) {
    const target = await realpath(path.resolve(root, file));
    if (target !== root && !target.startsWith(`${root}${path.sep}`)) throw new Error(`Judge file '${file}' leaves the Run Workspace.`);
    files[file] = await readFile(target, "utf8");
  }
  return { rubric: config.rubric, diffs, proofResults, files };
};

const normalizeJudgment = (value) => {
  if (!Number.isFinite(value?.score) || value.score < 0 || value.score > 1
    || !Array.isArray(value?.evidence) || !value.evidence.every((item) => typeof item === "string")
    || !Number.isFinite(value?.confidence) || value.confidence < 0 || value.confidence > 1) throw new Error("Judge returned an invalid structured Judgment.");
  const normalized = { score: value.score, evidence: value.evidence.map((item) => normalizeProofOutput(item.trim())), confidence: value.confidence };
  return { ...value, fingerprint: fingerprint(JSON.stringify(normalized)) };
};

export const executeBaselineRun = async (definition: any, {
  repository,
  worktreeRoot = path.join(tmpdir(), "loopcheck-runs"),
  evidence,
  codex = new CodexAppServer(),
  runId = crypto.randomUUID(),
  keepWorkspace = false,
  proofInjection,
  judge = runOpenAIJudge,
  requestIntervention,
  onEvent = () => {},
}: any = {}) => {
  const validation = validateLoopDefinition(definition);
  if (validation.errors.length) throw new Error(validation.errors.join(" "));
  const ownsEvidence = !evidence;
  const store = evidence ?? await openEvidenceStore(defaultEvidenceFile);
  const startedAtMs = Date.now();
  const run: any = { id: runId, status: "running", terminal: null, stopReason: null, workspace: null, workspaceDisposed: false, threadId: null, iterations: 0, tokens: 0, elapsedMs: 0, assisted: false, interventions: [], promotable: false, startedAt: new Date().toISOString(), completedAt: null, events: [] };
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
    run.promotable = terminal === "success" && !run.assisted && !proofInjection;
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
    let context = Object.freeze({ iteration: 0, proof: null, proofs: {}, judgment: null, judgmentApproved: false, approvalAccepted: false, approvalRejected: false, scoreImproved: false, bounds: { exceeded: false }, evidence: [] });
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
        return await finish(current.type, current.type === "success" ? (context.approvalAccepted ? "approval.accepted" : "proof.pass") : "terminal-state");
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
        const permissions = { ...definition.permissions, ...current.config.permissions };
        if (!run.threadId) run.threadId = await codex.start({ cwd: run.workspace, permissions });
        let interruptRequested = false;
        const interrupt = (reason) => {
          if (interruptRequested || !codex.interrupt) return;
          interruptRequested = true;
          Promise.resolve(codex.interrupt(run.threadId)).catch((error) => emit("run.interruptFailed", { reason, message: error.message }));
        };
        const wallTimer = setTimeout(() => interrupt("wall-clock-bound"), Math.max(0, definition.bounds.wallClockSeconds * 1000 - (Date.now() - startedAtMs)));
        let turn;
        try { turn = await codex.turn({
          threadId: run.threadId,
          prompt: permissions.localCommands ? prompt : `${prompt}\n\nDo not run local commands.`,
          permissions,
          onEvent: (event) => {
            if (event.method === "thread/tokenUsage/updated") {
              run.tokens = event.params.tokenUsage.total.totalTokens;
              emit("run.usage", { iterations: run.iterations, tokens: run.tokens });
              if (run.tokens >= definition.bounds.tokens) interrupt("token-bound");
            } else if (event.method === "item/reasoning/summaryTextDelta") {
              emit("codex.reasoning.summary", { nodeId: current.id, text: event.params.delta });
            } else if (!event.method.startsWith("item/reasoning/")) {
              emit("codex.event", { nodeId: current.id, event });
            }
          },
        }); } finally { clearTimeout(wallTimer); }
        while (turn.needsReview) {
          run.status = "needs-review";
          run.stopReason = turn.needsReview.method === "item/tool/requestUserInput" ? "clarification-required" : "permission-required";
          run.pendingReview = turn.needsReview;
          emit("run.needsReview", { nodeId: current.id, review: turn.needsReview });
          if (!requestIntervention) return run;
          const intervention = await requestIntervention(turn.needsReview, run);
          if (!intervention || !["permission", "clarification", "approval", "steering"].includes(intervention.kind)) throw new Error("A valid Loop Author intervention is required.");
          for (const [key, value] of Object.entries(intervention.permissions ?? {})) {
            if (value && !permissions[key]) throw new Error(`Intervention cannot widen Agent Step permission '${key}'.`);
          }
          const granted = intervention.response?.permissions ?? (turn.needsReview.method === "item/permissions/requestApproval" ? turn.needsReview.params.permissions : null);
          if (granted?.network && !permissions.networkAccess) throw new Error("Intervention cannot widen Agent Step network permission.");
          if (granted?.fileSystem && !permissions.outsideWorkspaceWrite) throw new Error("Intervention cannot widen Agent Step outside-workspace permission.");
          const record = { at: new Date().toISOString(), nodeId: current.id, review: turn.needsReview, intervention };
          run.assisted = true;
          run.interventions.push(record);
          delete run.pendingReview;
          run.status = "running";
          run.stopReason = null;
          emit("run.intervention", record);
          turn = await codex.resume({ review: turn.needsReview, intervention });
        }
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
        context = appendContext(context, { proof, proofs: { ...context.proofs, [current.id]: proof }, scoreImproved });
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
      if (current.type === "judge") {
        const payload = await previewJudgePayload(current.config, run.workspace, context.proofs);
        emit("judge.payload.preview", { nodeId: current.id, payload });
        const review = { kind: "judge-preview", payload };
        run.status = "needs-review";
        run.stopReason = "judge-preview-required";
        run.pendingReview = review;
        emit("run.needsReview", { nodeId: current.id, review });
        if (!requestIntervention) return run;
        const intervention = await requestIntervention(review, run);
        if (intervention?.kind !== "judge-preview") throw new Error("Judge payload preview confirmation is required.");
        delete run.pendingReview;
        run.status = "running";
        run.stopReason = null;
        emit("judge.execution.confirmed", { nodeId: current.id });
        const judgment = normalizeJudgment(await judge(payload));
        const judgmentApproved = judgment.score >= current.config.threshold;
        context = appendContext(context, { judgment, judgmentApproved });
        emit("judgment.completed", { nodeId: current.id, ...judgment, approved: judgmentApproved });
      }
      if (current.type === "approval") {
        const review = { kind: "approval", prompt: current.config.prompt, judgment: context.judgment };
        run.status = "needs-review";
        run.stopReason = "approval-required";
        run.pendingReview = review;
        emit("approval.requested", { nodeId: current.id, review });
        emit("run.needsReview", { nodeId: current.id, review });
        if (!requestIntervention) return run;
        const intervention = await requestIntervention(review, run);
        if (!intervention) return run;
        if (intervention.kind !== "approval" || typeof intervention.accepted !== "boolean") throw new Error("Loop Author approval or rejection is required.");
        const record = { at: new Date().toISOString(), nodeId: current.id, review, intervention };
        run.assisted = true;
        run.interventions.push(record);
        delete run.pendingReview;
        run.status = "running";
        run.stopReason = null;
        context = appendContext(context, { approvalAccepted: intervention.accepted, approvalRejected: !intervention.accepted });
        emit("run.intervention", record);
      }
      if (!["start", "agent", "proof", "judge", "approval", "decision"].includes(current.type)) throw new Error(`${current.type} execution is not available in this Baseline Run.`);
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
        const workspaceRoot = (await execFile("git", ["rev-parse", "--show-toplevel"], { cwd: run.workspace })).stdout.trim();
        await execFile("git", ["worktree", "remove", "--force", workspaceRoot], { cwd: repository });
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
