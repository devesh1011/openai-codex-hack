import { readJson, routeError } from "../../../lib/api.ts";
import { listBaselineRuns, startBaselineRun } from "../../../lib/baseline-runs.ts";
import { validateLoopDefinition } from "../../../lib/model.ts";

export async function POST(request) {
  try {
    const { definition } = await readJson(request);
    const validation = validateLoopDefinition(definition);
    if (validation.errors.length) return Response.json(validation, { status: 422 });
    return Response.json({ id: startBaselineRun(definition) }, { status: 202 });
  } catch (error) {
    return routeError(error);
  }
}

export async function GET() {
  return Response.json(await listBaselineRuns());
}
