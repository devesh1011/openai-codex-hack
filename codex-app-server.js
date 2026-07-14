import { spawn } from "node:child_process";

export class CodexAppServer {
  constructor() {
    this.nextId = 1;
    this.pending = new Map();
    this.waiters = [];
    this.listeners = new Set();
    this.buffer = "";
  }

  async start({ cwd }) {
    this.workspace = cwd;
    this.child = spawn("codex", ["app-server", "--stdio"], { stdio: ["pipe", "pipe", "pipe"] });
    this.child.stdout.setEncoding("utf8");
    this.child.stdout.on("data", (chunk) => this.consume(chunk));
    this.child.on("error", (error) => this.rejectPending(error));
    this.child.on("close", () => this.rejectPending(new Error("Codex app-server closed.")));
    await this.request("initialize", { clientInfo: { name: "loopcheck", version: "0.1" }, capabilities: null });
    const result = await this.request("thread/start", {
      cwd,
      approvalPolicy: "never",
      sandbox: "workspace-write",
      ephemeral: true,
      developerInstructions: "Work only inside the supplied Run Workspace. Do not access the network or paths outside it.",
    });
    return result.thread.id;
  }

  async turn({ threadId, prompt, onEvent }) {
    this.listeners.add(onEvent);
    const completed = this.waitFor("turn/completed", (params) => params.threadId === threadId);
    try {
      const result = await this.request("turn/start", {
        threadId,
        input: [{ type: "text", text: prompt, text_elements: [] }],
        sandboxPolicy: {
          type: "workspaceWrite",
          writableRoots: [this.workspace],
          networkAccess: false,
          excludeTmpdirEnvVar: true,
          excludeSlashTmp: true,
        },
      });
      const notification = await completed;
      const items = notification.turn.items ?? result.turn.items ?? [];
      return { turnId: result.turn.id, messages: items.filter((item) => item.type === "agentMessage").map((item) => item.text) };
    } finally {
      this.listeners.delete(onEvent);
    }
  }

  close() {
    this.child?.kill();
  }

  request(method, params) {
    const id = this.nextId++;
    const promise = new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
    this.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    return promise;
  }

  waitFor(method, matches) {
    return new Promise((resolve) => this.waiters.push({ method, matches, resolve }));
  }

  consume(chunk) {
    this.buffer += chunk;
    const lines = this.buffer.split("\n");
    this.buffer = lines.pop();
    for (const line of lines) {
      if (!line) continue;
      const message = JSON.parse(line);
      if (message.id !== undefined) {
        const pending = this.pending.get(message.id);
        if (!pending) continue;
        this.pending.delete(message.id);
        if (message.error) pending.reject(new Error(message.error.message));
        else pending.resolve(message.result);
        continue;
      }
      this.listeners.forEach((listener) => listener(message));
      const index = this.waiters.findIndex((waiter) => waiter.method === message.method && waiter.matches(message.params));
      if (index >= 0) this.waiters.splice(index, 1)[0].resolve(message.params);
    }
  }

  rejectPending(error) {
    this.pending.forEach(({ reject }) => reject(error));
    this.pending.clear();
  }
}

export const createFakeCodexAdapter = ({ message = "Work completed.", tokens = 0 } = {}) => {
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
