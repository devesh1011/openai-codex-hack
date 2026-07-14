import { readJson, routeError } from "../../../lib/api.js";
import { startBaselineRun } from "../../../lib/baseline-runs.js";
import { validateLoopDefinition } from "../../../public/model.js";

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
