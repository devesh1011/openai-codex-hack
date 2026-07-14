import { readJson, routeError } from "../../../lib/api.js";
import { listTestCampaigns, startTestCampaign } from "../../../lib/test-campaign-runs.js";
import { validateScenario } from "../../../lib/scenario-files.js";
import { validateLoopDefinition } from "../../../public/model.js";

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
