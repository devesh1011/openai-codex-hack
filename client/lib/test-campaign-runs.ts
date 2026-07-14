import path from "node:path";
import { tmpdir } from "node:os";

import { executeBaselineRun, openEvidenceStore } from "../baseline-run.ts";
import { diagnoseFailedTrial, reviewHardeningProposal } from "./loop-hardening.ts";
import { executeTestCampaign } from "./test-campaigns.ts";

const campaigns = globalThis.__loopcheckTestCampaigns ??= new Map();
const reviews = globalThis.__loopcheckTestCampaignReviews ??= new Map();

export const interveneTestCampaign = (id, intervention) => {
  const resume = reviews.get(id);
  if (!resume) return false;
  reviews.delete(id);
  resume(intervention);
  return true;
};

export const getTestCampaign = async (id, { evidence }: any = {}) => {
  if (campaigns.has(id)) return campaigns.get(id);
  const store = evidence ?? await openEvidenceStore();
  try { return store.readCampaign(id); } finally { if (!evidence) store.close(); }
};

export const listTestCampaigns = async ({ evidence }: any = {}) => {
  const store = evidence ?? await openEvidenceStore();
  try { return store.listCampaigns(); } finally { if (!evidence) store.close(); }
};

export const startTestCampaign = async (definition, scenario, {
  evidence,
  repository = process.cwd(),
  worktreeRoot = path.join(tmpdir(), "loopcheck-runs"),
  run,
}: any = {}) => {
  const store = evidence ?? await openEvidenceStore();
  const id = crypto.randomUUID();
  const live = { id, status: "running", phase: "baseline", events: [], definition, scenarioDefinition: scenario, startedAt: new Date().toISOString() };
  store.createCampaign({ id, definition, scenario, startedAt: live.startedAt });
  campaigns.set(id, live);
  // ponytail: bound process memory; SQLite remains the durable evidence source.
  while (campaigns.size > 50) campaigns.delete(campaigns.keys().next().value);
  const executeRun = run ?? ((loop, options) => executeBaselineRun(loop, { ...options, repository, worktreeRoot, evidence: store }));
  void executeTestCampaign(definition, scenario, {
    campaignId: id,
    run: async (loop, options) => {
      live.phase = options.proofInjection ? "scenario" : "baseline";
      return executeRun(loop, {
        ...options,
        requestIntervention: () => new Promise((resolve) => reviews.set(id, resolve)),
        onEvent: (event) => {
          live.status = event.type === "run.needsReview" ? "needs-review" : "running";
          live.events.push({ phase: live.phase, ...event });
        },
      });
    },
  }).then((campaign) => {
    Object.assign(live, campaign, { completedAt: new Date().toISOString() });
    store.completeCampaign(live);
  }).catch((error) => {
    Object.assign(live, { status: "completed", passed: false, error: error.message, completedAt: new Date().toISOString() });
    store.completeCampaign(live);
  }).finally(() => { if (!evidence) store.close(); });
  return id;
};

export const rerunTestCampaign = async (id, options: any = {}) => {
  const store = options.evidence ?? await openEvidenceStore();
  const source = store.readCampaign(id);
  if (!options.evidence) store.close();
  if (!source) return null;
  return startTestCampaign(source.hardening?.status === "accepted" ? source.hardenedDefinition : source.definition, source.scenarioDefinition, options);
};

export const diagnoseTestCampaign = async (id, trialIndex, options: any = {}) => {
  const store = options.evidence ?? await openEvidenceStore();
  try {
    const campaign = await getTestCampaign(id, { evidence: store });
    if (!campaign || campaign.status !== "completed") return null;
    campaign.hardening = await diagnoseFailedTrial(campaign, trialIndex, options);
    store.completeCampaign(campaign);
    campaigns.set(id, campaign);
    return campaign;
  } finally { if (!options.evidence) store.close(); }
};

export const reviewTestCampaignHardening = async (id, action, options: any = {}) => {
  const store = options.evidence ?? await openEvidenceStore();
  try {
    const campaign = await getTestCampaign(id, { evidence: store });
    if (!campaign) return null;
    reviewHardeningProposal(campaign, action);
    store.completeCampaign(campaign);
    campaigns.set(id, campaign);
    return campaign;
  } finally { if (!options.evidence) store.close(); }
};
