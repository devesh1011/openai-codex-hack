import { getBaselineRun } from "../../../../lib/baseline-runs.js";

export async function GET(_request, { params }) {
  const { id } = await params;
  const run = /^[0-9a-f-]+$/i.test(id) ? getBaselineRun(id) : null;
  return run ? Response.json(run) : Response.json({ error: "Baseline Run not found." }, { status: 404 });
}
