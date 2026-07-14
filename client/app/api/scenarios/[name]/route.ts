import { readFile } from "node:fs/promises";
import path from "node:path";

import { routeError } from "../../../../lib/api.ts";
import { parseScenarioFile } from "../../../../lib/scenario-files.ts";

export async function GET(_request, { params }) {
  try {
    const { name } = await params;
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/i.test(name)) return Response.json({ error: "Not found." }, { status: 404 });
    const source = await readFile(path.join(process.cwd(), ".loopcheck", "scenarios", `${name}.yaml`), "utf8");
    return Response.json(parseScenarioFile(source));
  } catch (error) {
    return routeError(error);
  }
}
