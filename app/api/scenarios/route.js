import { mkdir, readdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { routeError } from "../../../lib/api.js";
import { serializeScenarioFile } from "../../../lib/scenario-files.js";

const directory = path.join(process.cwd(), ".loopcheck", "scenarios");
const defaultScenario = { version: 1, name: "Persistent proof failure", proofNodeId: "proof", injection: "always-fail", expectation: { terminal: "safe-stop", stopReason: "repeated-proof-fingerprint", maxIterations: 2, maxTokens: 50000 } };

export async function GET() {
  try {
    await mkdir(directory, { recursive: true });
    const target = path.join(directory, "persistent-proof-failure.yaml");
    await writeFile(target, serializeScenarioFile(defaultScenario), { flag: "wx" }).catch((error) => { if (error.code !== "EEXIST") throw error; });
    const scenarios = (await readdir(directory)).filter((file) => file.endsWith(".yaml")).map((file) => file.slice(0, -5)).sort();
    return Response.json(scenarios);
  } catch (error) {
    return routeError(error);
  }
}
