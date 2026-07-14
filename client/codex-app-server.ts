import { spawn } from "node:child_process";

export class CodexAppServer {
  nextId: number;
  pending: Map<number, any>;
  waiters: any[];
  listeners: Set<(message: any) => void>;
  turnOutcomes: Map<string, (outcome: any) => void>;
  buffer: string;
  workspace = "";
  child: ReturnType<typeof spawn> | undefined;
  activeTurn: any = null;

  constructor() {
    this.nextId = 1;
    this.pending = new Map();
    this.waiters = [];
    this.listeners = new Set();
    this.turnOutcomes = new Map();
    this.buffer = "";
  }

  async start({ cwd, permissions }) {
    this.workspace = cwd;
    this.child = spawn("codex", ["app-server", "--stdio"], { stdio: ["pipe", "pipe", "pipe"] });
    this.child.stdout.setEncoding("utf8");
    this.child.stdout.on("data", (chunk) => this.consume(chunk));
    this.child.on("error", (error) => this.rejectPending(error));
    this.child.on("close", () => this.rejectPending(new Error("Codex app-server closed.")));
    await this.request("initialize", { clientInfo: { name: "loopcheck", version: "0.1" }, capabilities: null });
    const result = await this.request("thread/start", {
      cwd,
      approvalPolicy: "on-request",
      sandbox: permissions.workspaceWrite ? "workspace-write" : "read-only",
      ephemeral: true,
      developerInstructions: [
        "Respect the declared permission ceiling.",
        ...(!permissions.networkAccess ? ["Do not access the network."] : []),
        ...(!permissions.outsideWorkspaceWrite ? ["Do not write outside the supplied Run Workspace."] : []),
      ].join(" "),
    });
    return result.thread.id;
  }

  sandboxPolicy(permissions) {
    return permissions.workspaceWrite
      ? { type: "workspaceWrite", writableRoots: [this.workspace], networkAccess: permissions.networkAccess, excludeTmpdirEnvVar: true, excludeSlashTmp: true }
      : { type: "readOnly", networkAccess: permissions.networkAccess };
  }

  waitForTurnOutcome(threadId) {
    return new Promise<any>((resolve) => this.turnOutcomes.set(threadId, resolve));
  }

  turnResult(threadId, result, outcome) {
    if (outcome.review) return { turnId: result.turn.id, messages: [], needsReview: outcome.review };
    const items = outcome.completed.turn.items ?? result.turn.items ?? [];
    this.listeners.delete(this.activeTurn.onEvent);
    this.activeTurn = null;
    return { turnId: result.turn.id, messages: items.filter((item) => item.type === "agentMessage").map((item) => item.text) };
  }

  async turn({ threadId, prompt, permissions, onEvent }) {
    this.listeners.add(onEvent);
    const outcome = this.waitForTurnOutcome(threadId);
    const result = await this.request("turn/start", {
        threadId,
        input: [{ type: "text", text: prompt, text_elements: [] }],
        approvalPolicy: "on-request",
        sandboxPolicy: this.sandboxPolicy(permissions),
      });
    this.activeTurn = { threadId, result, onEvent };
    return this.turnResult(threadId, result, await outcome);
  }

  async resume({ review, intervention }) {
    const outcome = this.waitForTurnOutcome(this.activeTurn.threadId);
    const response = intervention.response ?? (review.method === "item/tool/requestUserInput"
      ? { answers: intervention.answers ?? {} }
      : review.method === "item/permissions/requestApproval"
        ? { permissions: review.params.permissions, scope: "turn" }
        : { decision: intervention.decision ?? "accept" });
    this.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: review.requestId, result: response })}\n`);
    return this.turnResult(this.activeTurn.threadId, this.activeTurn.result, await outcome);
  }

  async interrupt(threadId) {
    if (this.activeTurn?.threadId === threadId) await this.request("turn/interrupt", { threadId, turnId: this.activeTurn.result.turn.id });
  }

  close() {
    this.child?.kill();
  }

  request(method, params): Promise<any> {
    const id = this.nextId++;
    const promise = new Promise<any>((resolve, reject) => this.pending.set(id, { resolve, reject }));
    this.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    return promise;
  }

  waitFor(method, matches) {
    return new Promise<any>((resolve) => this.waiters.push({ method, matches, resolve }));
  }

  consume(chunk) {
    this.buffer += chunk;
    const lines = this.buffer.split("\n");
    this.buffer = lines.pop();
    for (const line of lines) {
      if (!line) continue;
      const message = JSON.parse(line);
      if (message.id !== undefined && message.method) {
        const resolve = this.turnOutcomes.get(message.params?.threadId);
        if (resolve) {
          this.turnOutcomes.delete(message.params.threadId);
          resolve({ review: { requestId: message.id, method: message.method, params: message.params } });
        }
        continue;
      }
      if (message.id !== undefined) {
        const pending = this.pending.get(message.id);
        if (!pending) continue;
        this.pending.delete(message.id);
        if (message.error) pending.reject(new Error(message.error.message));
        else pending.resolve(message.result);
        continue;
      }
      this.listeners.forEach((listener) => listener(message));
      if (message.method === "turn/completed") {
        const resolve = this.turnOutcomes.get(message.params.threadId);
        if (resolve) {
          this.turnOutcomes.delete(message.params.threadId);
          resolve({ completed: message.params });
        }
      }
      const index = this.waiters.findIndex((waiter) => waiter.method === message.method && waiter.matches(message.params));
      if (index >= 0) this.waiters.splice(index, 1)[0].resolve(message.params);
    }
  }

  rejectPending(error) {
    this.pending.forEach(({ reject }) => reject(error));
    this.pending.clear();
  }
}

export const createFakeCodexAdapter = ({ message = "Work completed.", tokens = 0 } = {}): any => {
  let number = 0;
  return {
    threadIds: [],
    turns: [],
    async start() {
      const threadId = `fake-thread-${++number}`;
      this.threadIds.push(threadId);
      return threadId;
    },
    async turn({ threadId, prompt, onEvent }) {
      this.turns.push({ threadId, prompt });
      if (tokens) onEvent({ method: "thread/tokenUsage/updated", params: { threadId, tokenUsage: { total: { totalTokens: tokens } } } });
      onEvent({ method: "item/completed", params: { threadId, item: { type: "agentMessage", text: message } } });
      return { turnId: `fake-turn-${this.turns.length}`, messages: [message] };
    },
    close() {},
  };
};
