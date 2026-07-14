import { getBaselineRun, interveneBaselineRun } from "../../../../lib/baseline-runs.ts";
import { readJson, routeError } from "../../../../lib/api.ts";

export async function GET(_request, { params }) {
  const { id } = await params;
  const run = /^[0-9a-f-]+$/i.test(id) ? await getBaselineRun(id) : null;
  return run ? Response.json(run) : Response.json({ error: "Baseline Run not found." }, { status: 404 });
}

export async function POST(request, { params }) {
  try {
    const { id } = await params;
    const { intervention } = await readJson(request);
    return interveneBaselineRun(id, intervention)
      ? Response.json({ resumed: true })
      : Response.json({ error: "Baseline Run does not need review." }, { status: 409 });
  } catch (error) {
    return routeError(error);
  }
}
