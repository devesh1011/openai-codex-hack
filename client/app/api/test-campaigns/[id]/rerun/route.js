import { rerunTestCampaign } from "../../../../../lib/test-campaign-runs.js";

export async function POST(_request, { params }) {
  const { id } = await params;
  const rerunId = /^[0-9a-f-]+$/i.test(id) ? await rerunTestCampaign(id) : null;
  return rerunId ? Response.json({ id: rerunId }, { status: 202 }) : Response.json({ error: "Test Campaign not found." }, { status: 404 });
}
