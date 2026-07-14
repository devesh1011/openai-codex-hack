import { mkdir, readdir } from "node:fs/promises";
import path from "node:path";

import { routeError } from "../../../lib/api.js";

const directory = path.join(process.cwd(), ".loopcheck", "scenarios");

export async function GET() {
  try {
    await mkdir(directory, { recursive: true });
    const scenarios = (await readdir(directory)).filter((file) => file.endsWith(".yaml")).map((file) => file.slice(0, -5)).sort();
    return Response.json(scenarios);
  } catch (error) {
    return routeError(error);
  }
}
