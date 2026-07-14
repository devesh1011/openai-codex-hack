import { readJson, routeError } from "../../../../../lib/api.js";
import { diagnoseTestCampaign, reviewTestCampaignHardening } from "../../../../../lib/test-campaign-runs.js";

export async function POST(request, { params }) {
  try {
    const { id } = await params;
    if (!/^[0-9a-f-]+$/i.test(id)) return Response.json({ error: "Test Campaign not found." }, { status: 404 });
    const { action, trialIndex } = await readJson(request);
    const campaign = action === "diagnose"
      ? await diagnoseTestCampaign(id, trialIndex)
      : await reviewTestCampaignHardening(id, action);
    return campaign ? Response.json(campaign) : Response.json({ error: "Test Campaign not found or incomplete." }, { status: 404 });
  } catch (error) {
    return routeError(error);
  }
}
