import { isDeepStrictEqual } from "node:util";

import { parseLoopFile, serializeLoopFile, validateLoopDefinition } from "../public/model.js";

const hardeningSchema = {
  type: "object",
  properties: {
    summary: { type: "string" },
    evidenceEventSequences: { type: "array", items: { type: "integer" } },
    recommendation: { type: "string" },
    proposedLoopFile: { type: "string" },
  },
  required: ["summary", "evidenceEventSequences", "recommendation", "proposedLoopFile"],
  additionalProperties: false,
};

const runOpenAIHardening = async (payload) => {
  if (!process.env.OPENAI_API_KEY) throw new Error("OPENAI_API_KEY is required for GPT Diagnosis.");
  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: { authorization: `Bearer ${process.env.OPENAI_API_KEY}`, "content-type": "application/json" },
    body: JSON.stringify({
      model: process.env.LOOPCHECK_JUDGE_MODEL ?? "gpt-5.6",
      input: [
        { role: "system", content: "Diagnose only from supplied captured evidence and cite its event sequence numbers. Return a complete proposed Loop File. Change only prompts, Decision Rules, Proof Steps, or Loop Bounds. Never change application code or Test Scenario data." },
        { role: "user", content: JSON.stringify(payload) },
      ],
      text: { format: { type: "json_schema", name: "loopcheck_hardening", schema: hardeningSchema, strict: true } },
    }),
  });
  const body = await response.json();
  if (!response.ok) throw new Error(body.error?.message ?? "GPT Diagnosis request failed.");
  const content = body.output?.find((item) => item.type === "message")?.content?.[0];
  if (content?.type === "refusal") throw new Error(`GPT Diagnosis refused: ${content.refusal}`);
  if (content?.type !== "output_text") throw new Error("GPT Diagnosis returned no structured output.");
  return JSON.parse(content.text);
};

const allowedDefinition = (current, proposed) => {
  const allowed = structuredClone(current);
  for (const field of ["iterations", "tokens", "wallClockSeconds"]) allowed.bounds[field] = proposed.bounds?.[field];
  for (const node of allowed.nodes) {
    const next = proposed.nodes?.find((candidate) => candidate.id === node.id);
    if (!next) continue;
    if (node.type === "proof") node.config = next.config;
    else {
      if ("prompt" in (node.config ?? {}) || "prompt" in (next.config ?? {})) node.config.prompt = next.config?.prompt;
      if (node.type === "decision") node.config.rules = next.config?.rules;
    }
  }
  for (const edge of allowed.edges) {
    const next = proposed.edges?.find((candidate) => candidate.id === edge.id);
    if (next && current.nodes.find((node) => node.id === edge.from)?.type === "decision") edge.when = next.when;
  }
  return allowed;
};

export const validateHardeningProposal = (current, proposed) => {
  const validation = validateLoopDefinition(proposed);
  if (validation.errors.length) return validation.errors;
  return isDeepStrictEqual(allowedDefinition(current, proposed), proposed)
    ? []
    : ["Hardening Proposal changes fields outside prompts, Decision Rules, Proof Steps, or Loop Bounds."];
};

const loopFileDiff = (current, proposed) => {
  const before = serializeLoopFile(current).split("\n");
  const after = serializeLoopFile(proposed).split("\n");
  return ["--- current.loop.yaml", "+++ proposed.loop.yaml", ...before.flatMap((line, index) => line === after[index] ? [] : [`@@ -${index + 1} +${index + 1} @@`, `-${line}`, `+${after[index]}`])].join("\n");
};

export const diagnoseFailedTrial = async (campaign, trialIndex, { diagnose = runOpenAIHardening } = {}) => {
  const trial = campaign.scenario?.trials?.[trialIndex];
  if (!trial || trial.expectationPassed) throw new Error("GPT Diagnosis requires a failed Scenario Trial.");
  const result = await diagnose({
    expectation: campaign.scenario.expectation,
    capturedRunEvidence: {
      terminal: trial.terminal,
      stopReason: trial.stopReason,
      iterations: trial.iterations,
      tokens: trial.tokens,
      elapsedMs: trial.elapsedMs,
      assisted: trial.assisted,
      events: trial.events,
    },
    currentLoopFile: serializeLoopFile(campaign.definition),
  });
  const sequences = new Set(trial.events.map((event) => event.sequence));
  if (!result.summary?.trim() || !result.recommendation?.trim()
    || !result.evidenceEventSequences?.length
    || !result.evidenceEventSequences.every((sequence) => Number.isInteger(sequence) && sequences.has(sequence))) {
    throw new Error("GPT Diagnosis is not grounded in captured run evidence.");
  }
  const definition = parseLoopFile(result.proposedLoopFile);
  const errors = validateHardeningProposal(campaign.definition, definition);
  if (errors.length) throw new Error(errors.join(" "));
  return {
    trialIndex,
    status: "pending",
    diagnosis: { summary: result.summary.trim(), evidenceEventSequences: result.evidenceEventSequences, recommendation: result.recommendation.trim() },
    proposal: { definition, diff: loopFileDiff(campaign.definition, definition) },
  };
};

export const reviewHardeningProposal = (campaign, action) => {
  if (!campaign.hardening || campaign.hardening.status !== "pending") throw new Error("No Hardening Proposal awaits review.");
  if (!["accept", "reject"].includes(action)) throw new Error("Hardening Proposal action must be accept or reject.");
  if (action === "accept") {
    const errors = validateHardeningProposal(campaign.definition, campaign.hardening.proposal.definition);
    if (errors.length) throw new Error(errors.join(" "));
    campaign.hardenedDefinition = structuredClone(campaign.hardening.proposal.definition);
    campaign.requiresFreshCampaign = true;
  }
  campaign.hardening.status = action === "accept" ? "accepted" : "rejected";
  return campaign;
};
