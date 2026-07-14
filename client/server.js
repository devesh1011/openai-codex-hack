import { createServer } from "node:http";
import { mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { executeBaselineRun } from "./baseline-run.js";
import { parseLoopFile, serializeLoopFile, validateLoopDefinition } from "./public/model.js";

const rootDirectory = path.dirname(fileURLToPath(import.meta.url));
const publicDirectory = path.join(rootDirectory, "public");
const defaultLoopDirectory = path.join(rootDirectory, ".loopcheck", "loops");
const contentTypes = { ".css": "text/css; charset=utf-8", ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8" };

const send = (response, status, body, type = "application/json; charset=utf-8") => {
  response.writeHead(status, { "content-type": type });
  response.end(body);
};

const readJson = async (request) => {
  let body = "";
  for await (const chunk of request) {
    body += chunk;
    if (body.length > 1_000_000) throw new Error("Request body is too large.");
  }
  return JSON.parse(body);
};

const loopName = (pathname) => {
  const match = pathname.match(/^\/api\/loops\/([a-z0-9][a-z0-9-]{0,63})$/i);
  return match?.[1] ?? null;
};

const baselineRunId = (pathname) => pathname.match(/^\/api\/baseline-runs\/([0-9a-f-]+)$/i)?.[1] ?? null;

export const createLoopcheckServer = ({ loopDirectory = defaultLoopDirectory, repository = rootDirectory, runBaseline = executeBaselineRun } = {}) => {
  const baselineRuns = new Map();
  return createServer(async (request, response) => {
    const url = new URL(request.url, "http://localhost");
    const name = loopName(url.pathname);
    const runId = baselineRunId(url.pathname);
    try {
    if (request.method === "POST" && url.pathname === "/api/baseline-runs") {
      const { definition } = await readJson(request);
      const validation = validateLoopDefinition(definition);
      if (validation.errors.length) return send(response, 422, JSON.stringify(validation));
      const id = crypto.randomUUID();
      const live = { id, status: "starting", terminal: null, stopReason: null, workspace: null, threadId: null, events: [] };
      baselineRuns.set(id, live);
      // ponytail: retain only the latest 50 live records; SQLite owns durable history.
      while (baselineRuns.size > 50) baselineRuns.delete(baselineRuns.keys().next().value);
      void runBaseline(definition, {
        repository,
        runId: id,
        onEvent: (event) => { live.status = "running"; live.events.push(event); },
      }).then((run) => Object.assign(live, run)).catch((error) => Object.assign(live, { status: "completed", terminal: "run-error", stopReason: error.message }));
      return send(response, 202, JSON.stringify({ id }));
    }
    if (runId && request.method === "GET") {
      const run = baselineRuns.get(runId);
      return run ? send(response, 200, JSON.stringify(run)) : send(response, 404, JSON.stringify({ error: "Baseline Run not found." }));
    }
    if (request.method === "GET" && url.pathname === "/api/loops") {
      await mkdir(loopDirectory, { recursive: true });
      const loops = (await readdir(loopDirectory)).filter((file) => file.endsWith(".yaml")).map((file) => file.slice(0, -5)).sort();
      return send(response, 200, JSON.stringify(loops));
    }
    if (name && request.method === "GET") {
      const source = await readFile(path.join(loopDirectory, `${name}.yaml`), "utf8");
      return send(response, 200, JSON.stringify(parseLoopFile(source)));
    }
    if (name && request.method === "PUT") {
      const definition = await readJson(request);
      const result = validateLoopDefinition(definition);
      if (result.errors.length) return send(response, 422, JSON.stringify(result));
      await mkdir(loopDirectory, { recursive: true });
      const target = path.join(loopDirectory, `${name}.yaml`);
      const temporary = `${target}.${crypto.randomUUID()}.tmp`;
      try {
        await writeFile(temporary, serializeLoopFile(definition));
        await rename(temporary, target);
      } finally {
        await rm(temporary, { force: true });
      }
      return send(response, 204, "");
    }
    if (url.pathname.startsWith("/api/")) return send(response, 404, JSON.stringify({ error: "Not found." }));

    const requested = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
    const file = path.resolve(publicDirectory, requested);
    if (!file.startsWith(`${publicDirectory}${path.sep}`) && file !== path.join(publicDirectory, "index.html")) return send(response, 403, "Forbidden", "text/plain; charset=utf-8");
    const body = await readFile(file);
    return send(response, 200, body, contentTypes[path.extname(file)] ?? "application/octet-stream");
  } catch (error) {
      if (error.code === "ENOENT") return send(response, 404, JSON.stringify({ error: "Not found." }));
      if (error instanceof SyntaxError) return send(response, 400, JSON.stringify({ error: "Invalid JSON." }));
      return send(response, 500, JSON.stringify({ error: error.message }));
    }
  });
};

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const server = createLoopcheckServer();
  server.listen(4173, "127.0.0.1", () => console.log("Loopcheck at http://127.0.0.1:4173"));
}
