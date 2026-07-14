import { getTestCampaign } from "../../../../lib/test-campaign-runs.js";

export async function GET(_request, { params }) {
  const { id } = await params;
  const campaign = /^[0-9a-f-]+$/i.test(id) ? getTestCampaign(id) : null;
  return campaign ? Response.json(campaign) : Response.json({ error: "Test Campaign not found." }, { status: 404 });
}
