import { mkdir, readdir } from "node:fs/promises";
import path from "node:path";

import { routeError } from "../../../lib/api.js";

const loopDirectory = path.join(process.cwd(), ".loopcheck", "loops");

export async function GET() {
  try {
    await mkdir(loopDirectory, { recursive: true });
    const loops = (await readdir(loopDirectory)).filter((file) => file.endsWith(".yaml")).map((file) => file.slice(0, -5)).sort();
    return Response.json(loops);
  } catch (error) {
    return routeError(error);
  }
}
