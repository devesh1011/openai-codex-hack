import { getTestCampaign, interveneTestCampaign } from "../../../../lib/test-campaign-runs.ts";
import { readJson, routeError } from "../../../../lib/api.ts";

export async function GET(_request, { params }) {
  const { id } = await params;
  const campaign = /^[0-9a-f-]+$/i.test(id) ? await getTestCampaign(id) : null;
  return campaign ? Response.json(campaign) : Response.json({ error: "Test Campaign not found." }, { status: 404 });
}

export async function POST(request, { params }) {
  try {
    const { id } = await params;
    const { intervention } = await readJson(request);
    return interveneTestCampaign(id, intervention)
      ? Response.json({ resumed: true })
      : Response.json({ error: "Test Campaign does not need review." }, { status: 409 });
  } catch (error) {
    return routeError(error);
  }
}
