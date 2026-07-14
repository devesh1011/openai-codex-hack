import { readJson, routeError } from "../../../lib/api.ts";
import { listTestCampaigns, startTestCampaign } from "../../../lib/test-campaign-runs.ts";
import { validateScenario } from "../../../lib/scenario-files.ts";
import { validateLoopDefinition } from "../../../lib/model.ts";

export async function POST(request) {
  try {
    const { definition, scenario } = await readJson(request);
    const loop = validateLoopDefinition(definition);
    const testScenario = validateScenario(scenario);
    const errors = [...loop.errors, ...testScenario.errors];
    if (errors.length) return Response.json({ errors }, { status: 422 });
    return Response.json({ id: await startTestCampaign(definition, scenario) }, { status: 202 });
  } catch (error) {
    return routeError(error);
  }
}

export async function GET() {
  return Response.json(await listTestCampaigns());
}
