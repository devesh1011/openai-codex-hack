import { blankLoopDefinition, routeConditions, templates, validateLoopDefinition } from "../lib/model.ts";

const $ = (selector: string): any => document.querySelector(selector);
const picker = $("#definition-picker");
const nodeLayer = $("#node-layer");
const edgeLayer = $("#edge-layer");
const inspector = $("#inspector-content");
const title = $("#canvas-title");
const status = $("#connection-status");
const toast = $("#toast");
const modePill = $("#mode-pill");
const runButton = $("#run-baseline");
const scenarioPicker = $("#scenario-picker");
const campaignButton = $("#run-campaign");
const historyPicker = $("#history-picker");
const historyButton = $("#inspect-history");

const labels = {
  start: "Start", agent: "Agent Step", proof: "Proof Step", judge: "Judge Step", approval: "Approval Step", decision: "Decision Step", success: "Success", "safe-stop": "Safe Stop", "run-error": "Run Error",
};
const defaults = {
  agent: { prompt: "Describe the work Codex should attempt." },
  proof: { command: "npm test", scorePattern: "", scoreDirection: "higher", normalizationPatterns: [] },
  judge: { rubric: "Describe the semantic quality to assess.", diffs: ["workspace"], proofResults: [], files: [], threshold: 0.8 },
  approval: { prompt: "Approve semantic completion?" },
  decision: { rules: [] },
};
const state = { definition: structuredClone(templates["fix-until-tests-pass"]), selectedNode: null, connectFrom: null, saved: [], history: [], mode: "edit", run: null, campaign: null };
let toastTimer;

const nodeById = (id) => state.definition.nodes.find((node) => node.id === id);
const slug = (value) => value.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 64) || "untitled-loop";
const showToast = (message, isError = false) => {
  toast.textContent = message;
  toast.className = `toast show${isError ? " error" : ""}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.className = "toast", 2400);
};

const nodeRunState = (id) => {
  if (state.mode !== "run") return "";
  // ponytail: Loop Canvas graphs are compact; index evidence if run/event volume grows.
  const events = state.run?.events.filter((event) => event.nodeId === id) ?? [];
  const latest = events.at(-1);
  if (["node.started", "agent.started"].includes(latest?.type)) return "running";
  if (latest) return "completed";
  return "";
};

const renderMode = () => {
  const running = state.mode === "run";
  modePill.innerHTML = `<span class="signal"></span> ${running ? "RUN MODE" : "EDIT MODE"}`;
  modePill.classList.toggle("running", running);
  runButton.disabled = running && (Boolean(state.campaign) || state.run?.status !== "completed");
  runButton.textContent = running ? (state.campaign ? "Run Baseline" : (state.run?.status === "completed" ? "Return to edit" : "Baseline running")) : "Run Baseline ↗";
  campaignButton.disabled = running && state.campaign?.status !== "completed";
  campaignButton.textContent = running ? (state.campaign?.status === "completed" ? "Return to edit" : "Campaign running") : "Run Campaign ↗";
  document.body.classList.toggle("is-running", running);
  picker.disabled = running;
  scenarioPicker.disabled = running;
  historyPicker.disabled = running;
  historyButton.disabled = running || !historyPicker.value;
  $("#new-loop").disabled = running;
  $("#save-loop").disabled = running;
  document.querySelectorAll<HTMLButtonElement>("[data-node-type]").forEach((button) => button.disabled = running);
};

const edgePath = (from, to) => {
  const x1 = from.x + 174, y1 = from.y + 40, x2 = to.x, y2 = to.y + 40;
  const bend = Math.max(70, Math.abs(x2 - x1) * .45);
  return `M ${x1} ${y1} C ${x1 + bend} ${y1}, ${x2 - bend} ${y2}, ${x2} ${y2}`;
};

const renderEdges = () => {
  edgeLayer.replaceChildren();
  const marker = document.createElementNS("http://www.w3.org/2000/svg", "marker");
  marker.setAttribute("id", "arrow"); marker.setAttribute("markerWidth", "8"); marker.setAttribute("markerHeight", "8"); marker.setAttribute("refX", "7"); marker.setAttribute("refY", "4"); marker.setAttribute("orient", "auto");
  const arrow = document.createElementNS("http://www.w3.org/2000/svg", "path"); arrow.setAttribute("d", "M 0 0 L 8 4 L 0 8 z"); arrow.setAttribute("fill", "#60705f"); marker.append(arrow);
  const defs = document.createElementNS("http://www.w3.org/2000/svg", "defs"); defs.append(marker); edgeLayer.append(defs);
  for (const edge of state.definition.edges) {
    const from = nodeById(edge.from); const to = nodeById(edge.to); if (!from || !to) continue;
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", edgePath(from, to)); path.setAttribute("class", "edge"); path.setAttribute("marker-end", "url(#arrow)"); edgeLayer.append(path);
    const label = document.createElementNS("http://www.w3.org/2000/svg", "text"); label.setAttribute("x", String((from.x + to.x + 174) / 2)); label.setAttribute("y", String((from.y + to.y) / 2 + 31)); label.setAttribute("class", "edge-label"); label.textContent = edge.when ?? "always"; edgeLayer.append(label);
  }
};

const renderGraph = () => {
  title.textContent = state.definition.name;
  nodeLayer.replaceChildren();
  renderEdges();
  for (const current of state.definition.nodes) {
    const card = document.createElement("article");
    card.className = `loop-node ${current.type} ${nodeRunState(current.id)}${state.selectedNode === current.id ? " selected" : ""}`;
    card.style.left = `${current.x}px`; card.style.top = `${current.y}px`; card.tabIndex = 0;
    const type = document.createElement("span"); type.className = "node-type"; type.textContent = labels[current.type];
    const name = document.createElement("span"); name.className = "node-label"; name.textContent = current.label;
    const id = document.createElement("span"); id.className = "node-id"; id.textContent = current.id;
    const port = document.createElement("button"); port.className = `signal-port${state.connectFrom === current.id ? " armed" : ""}`; port.type = "button"; port.disabled = state.mode === "run"; port.ariaLabel = `Connect from ${current.label}`;
    port.addEventListener("click", (event) => { event.stopPropagation(); state.connectFrom = state.connectFrom === current.id ? null : current.id; renderGraph(); renderStatus(); });
    card.append(type, name, id, port);
    let dragging = false; let moved = false; let offsetX = 0; let offsetY = 0;
    card.addEventListener("pointerdown", (event) => {
      if (state.mode === "run") return;
      if (event.target === port) return;
      dragging = true; moved = false; offsetX = event.clientX - current.x; offsetY = event.clientY - current.y; card.setPointerCapture(event.pointerId);
    });
    card.addEventListener("pointermove", (event) => {
      if (!dragging) return;
      moved = true; current.x = Math.max(0, Math.round(event.clientX - offsetX)); current.y = Math.max(0, Math.round(event.clientY - offsetY)); card.style.left = `${current.x}px`; card.style.top = `${current.y}px`; renderEdges();
    });
    card.addEventListener("pointerup", () => { dragging = false; });
    card.addEventListener("click", () => {
      if (state.mode === "run") { state.selectedNode = current.id; renderInspector(); return; }
      if (moved) return;
      if (state.connectFrom && state.connectFrom !== current.id) {
        const exists = state.definition.edges.some((edge) => edge.from === state.connectFrom && edge.to === current.id);
        if (!exists) state.definition.edges.push({ id: `edge-${crypto.randomUUID().slice(0, 8)}`, from: state.connectFrom, to: current.id, when: "always" });
        state.connectFrom = null;
      }
      state.selectedNode = current.id; renderAll();
    });
    card.addEventListener("keydown", (event) => { if (event.key === "Enter") card.click(); });
    nodeLayer.append(card);
  }
};

const renderStatus = () => {
  if (state.mode === "run") {
    if (state.campaign?.status === "completed") status.textContent = `CAMPAIGN ${state.campaign.passed ? "PASS" : "FAIL"} · ${state.run?.stopReason ?? state.campaign.error ?? "expectation not met"}`;
    else status.textContent = state.run?.terminal ? `${state.run.terminal.toUpperCase()} · ${state.run.stopReason}` : `${state.campaign ? "Test Campaign" : "Baseline Run"} · ${state.run?.events.length ?? 0} evidence events`;
    status.classList.add("armed");
    return;
  }
  const from = nodeById(state.connectFrom);
  status.textContent = from ? `Signal armed from ${from.label} — select destination` : "Select a signal port to connect";
  status.classList.toggle("armed", Boolean(from));
};

const addField = (parent, label, value, onChange, { multiline = false, type = "text" } = {}) => {
  const wrap = document.createElement("div"); wrap.className = "field";
  const caption = document.createElement("label"); caption.textContent = label;
  const input = multiline ? document.createElement("textarea") : document.createElement("input"); if (input instanceof HTMLInputElement) input.type = type; input.value = value ?? ""; input.disabled = state.mode === "run";
  input.addEventListener(multiline ? "input" : "change", () => { onChange(input.value); renderGraph(); renderValidation(); });
  wrap.append(caption, input); parent.append(wrap);
};

const removeNode = (id) => {
  state.definition.nodes = state.definition.nodes.filter((node) => node.id !== id);
  state.definition.edges = state.definition.edges.filter((edge) => edge.from !== id && edge.to !== id);
  state.selectedNode = null;
  renderAll();
};

const appendRunEvidence = (parent) => {
  if (state.mode !== "run" || !state.run) return;
  const panel = document.createElement("section"); panel.className = "run-evidence";
  const kicker = document.createElement("span"); kicker.className = "section-kicker"; kicker.textContent = state.campaign ? "TEST CAMPAIGN" : "BASELINE RUN";
  const outcome = document.createElement("strong"); outcome.textContent = state.run.terminal ? `${state.run.terminal.toUpperCase()} / ${state.run.stopReason}` : state.run.status.toUpperCase();
  const result = state.campaign?.status === "completed" ? `${state.campaign.passed ? "PASS" : "FAIL"} · ` : "";
  const meta = document.createElement("p"); meta.textContent = `${result}${state.run.iterations ?? 0} iterations · ${state.run.tokens ?? 0} tokens · ${state.run.elapsedMs ?? 0}ms`;
  panel.append(kicker, outcome, meta);
  if (state.campaign?.baseline) {
    const baseline = document.createElement("button"); baseline.className = "evidence-run"; baseline.textContent = `Baseline · ${state.campaign.baseline.terminal} · ${state.campaign.baseline.iterations}i · ${state.campaign.baseline.tokens}t · ${state.campaign.baseline.elapsedMs}ms`; baseline.addEventListener("click", () => { state.run = state.campaign.baseline; renderAll(); }); panel.append(baseline);
  }
  for (const [index, trial] of (state.campaign?.scenario?.trials ?? []).entries()) {
    const summary = document.createElement("button"); summary.className = "evidence-run"; summary.textContent = `Trial ${index + 1} ${trial.expectationPassed ? "PASS" : "FAIL"} · ${trial.terminal}/${trial.stopReason} · ${trial.iterations}i · ${trial.tokens}t · ${trial.elapsedMs}ms`; summary.addEventListener("click", () => { state.run = trial; renderAll(); }); panel.append(summary);
  }
  const trialIndex = state.campaign?.scenario?.trials?.findIndex((trial) => trial.id === state.run.id) ?? -1;
  if (state.campaign?.status === "completed" && trialIndex >= 0 && !state.run.expectationPassed && !state.campaign.hardening) {
    const diagnose = document.createElement("button"); diagnose.className = "button"; diagnose.textContent = "Diagnose and propose hardening"; diagnose.addEventListener("click", async () => {
      diagnose.disabled = true;
      const response = await fetch(`/api/test-campaigns/${state.campaign.id}/hardening`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "diagnose", trialIndex }) });
      if (!response.ok) return showToast("GPT Diagnosis could not be produced.", true);
      state.campaign = await response.json(); renderAll();
    }); panel.append(diagnose);
  }
  if (state.campaign?.hardening) {
    const { hardening } = state.campaign;
    const diagnosis = document.createElement("p"); diagnosis.textContent = `${hardening.diagnosis.summary} Evidence: ${hardening.diagnosis.evidenceEventSequences.map((sequence) => `#${sequence}`).join(", ")}. ${hardening.diagnosis.recommendation}`;
    const diff = document.createElement("pre"); diff.textContent = hardening.proposal.diff;
    panel.append(diagnosis, diff);
    if (hardening.status === "pending") for (const action of ["accept", "reject"]) {
      const review = document.createElement("button"); review.className = action === "accept" ? "button primary" : "button"; review.textContent = `${action === "accept" ? "Accept" : "Reject"} proposal`; review.addEventListener("click", async () => {
        review.disabled = true;
        const response = await fetch(`/api/test-campaigns/${state.campaign.id}/hardening`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action }) });
        if (!response.ok) return showToast("Hardening Proposal review failed.", true);
        state.campaign = await response.json();
        if (action === "accept") state.definition = state.campaign.hardenedDefinition;
        renderAll();
      }); panel.append(review);
    }
  }
  if (state.campaign?.status === "completed") {
    const rerun = document.createElement("button"); rerun.className = "button"; rerun.textContent = state.campaign.hardening?.status === "accepted" ? "Start fresh Test Campaign" : "Rerun complete scenario"; rerun.addEventListener("click", async () => {
      const response = await fetch(`/api/test-campaigns/${state.campaign.id}/rerun`, { method: "POST" });
      if (!response.ok) return showToast("Test Scenario could not be rerun.", true);
      state.campaign = { ...(await response.json()), status: "running", events: [] }; state.run = { status: "running", events: [] }; renderAll(); pollTestCampaign(state.campaign.id);
    }); panel.append(rerun);
  }
  if (state.run.workspace) { const workspace = document.createElement("code"); workspace.textContent = state.run.workspace; panel.append(workspace); }
  const relevant = state.run.events.filter((event) => !state.selectedNode || event.nodeId === state.selectedNode);
  for (const event of relevant) {
    const detail = document.createElement("details"); detail.className = "evidence-line";
    const summary = document.createElement("summary"); summary.textContent = `${event.sequence ?? "–"} · ${event.type}`;
    const raw = document.createElement("pre"); raw.textContent = JSON.stringify(event, null, 2);
    detail.append(summary, raw); panel.append(detail);
  }
  const review = state.run.events.findLast((event) => event.type === "run.needsReview")?.review;
  if (state.run.status === "needs-review" && ["judge-preview", "approval"].includes(review?.kind)) {
    const choices: Array<[string, any]> = review.kind === "judge-preview" ? [["Run Judge", { kind: "judge-preview" }]] : [["Approve semantic completion", { kind: "approval", accepted: true }], ["Reject", { kind: "approval", accepted: false }]];
    for (const [label, intervention] of choices) {
      const action = document.createElement("button"); action.className = `button${intervention.accepted === false ? "" : " primary"}`; action.textContent = label;
      action.addEventListener("click", async () => {
        action.disabled = true;
      const endpoint = state.campaign ? `/api/test-campaigns/${state.campaign.id}` : `/api/baseline-runs/${state.run.id}`;
        const response = await fetch(endpoint, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ intervention }) });
        if (!response.ok) showToast("Review response could not be recorded.", true);
      });
      panel.append(action);
    }
  }
  parent.append(panel);
};

const renderInspector = () => {
  inspector.replaceChildren();
  const heading = document.createElement("h2"); heading.className = "inspector-heading"; heading.textContent = "Definition"; inspector.append(heading);
  const fields = document.createElement("div"); fields.className = "field-group";
  addField(fields, "Loop name", state.definition.name, (value) => { state.definition.name = value || "Untitled Loop"; title.textContent = state.definition.name; });
  const boundsRow = document.createElement("div"); boundsRow.className = "field-row";
  for (const [key, label] of [["iterations", "Iterations"], ["tokens", "Tokens"], ["wallClockSeconds", "Seconds"]]) addField(boundsRow, label, state.definition.bounds[key], (value) => { state.definition.bounds[key] = Number(value); }, { type: "number" });
  fields.append(boundsRow); inspector.append(fields);
  const ruleLine = document.createElement("div"); ruleLine.className = "edge-editor"; ruleLine.innerHTML = "<span class='section-kicker'>CONNECTIONS</span>"; inspector.append(ruleLine);
  for (const edge of state.definition.edges) {
    const row = document.createElement("div"); row.className = "edge-row";
    const name = document.createElement("span"); name.textContent = `${edge.from} → ${edge.to}`;
    const select = document.createElement("select");
    for (const condition of routeConditions) { const option = new Option(condition, condition, false, edge.when === condition); select.append(option); }
    select.disabled = state.mode === "run"; select.addEventListener("change", () => { edge.when = select.value; renderGraph(); renderValidation(); });
    const remove = document.createElement("button"); remove.textContent = "×"; remove.disabled = state.mode === "run"; remove.ariaLabel = `Remove connection ${edge.id}`; remove.addEventListener("click", () => { state.definition.edges = state.definition.edges.filter((candidate) => candidate.id !== edge.id); renderAll(); });
    row.append(name, select, remove); ruleLine.append(row);
  }
  appendRunEvidence(inspector);
  const current = nodeById(state.selectedNode);
  const divider = document.createElement("hr"); divider.className = "divider"; inspector.append(divider);
  if (!current) { const empty = document.createElement("p"); empty.className = "empty-inspector"; empty.textContent = "Select a Loop Canvas card to configure it."; inspector.append(empty); return; }
  const nodeHeading = document.createElement("h2"); nodeHeading.className = "inspector-heading"; nodeHeading.textContent = labels[current.type]; inspector.append(nodeHeading);
  const nodeFields = document.createElement("div"); nodeFields.className = "field-group";
  addField(nodeFields, "Label", current.label, (value) => { current.label = value || labels[current.type]; });
  if (current.type === "agent") addField(nodeFields, "Prompt", current.config.prompt, (value) => { current.config.prompt = value; }, { multiline: true });
  if (current.type === "proof") {
    addField(nodeFields, "Command", current.config.command, (value) => { current.config.command = value; }, { multiline: true });
    addField(nodeFields, "Score extraction pattern", current.config.scorePattern, (value) => { current.config.scorePattern = value; });
    addField(nodeFields, "Score direction", current.config.scoreDirection ?? "higher", (value) => { current.config.scoreDirection = value; });
    addField(nodeFields, "Output mask patterns", (current.config.normalizationPatterns ?? []).join(", "), (value) => { current.config.normalizationPatterns = value.split(",").map((item) => item.trim()).filter(Boolean); });
  }
  if (current.type === "judge") {
    addField(nodeFields, "Rubric", current.config.rubric, (value) => { current.config.rubric = value; }, { multiline: true });
    addField(nodeFields, "Selected diffs", (current.config.diffs ?? []).join(", "), (value) => { current.config.diffs = value.split(",").map((item) => item.trim()).filter(Boolean); });
    addField(nodeFields, "Proof Results", (current.config.proofResults ?? []).join(", "), (value) => { current.config.proofResults = value.split(",").map((item) => item.trim()).filter(Boolean); });
    addField(nodeFields, "Named files", (current.config.files ?? []).join(", "), (value) => { current.config.files = value.split(",").map((item) => item.trim()).filter(Boolean); });
    addField(nodeFields, "Approval threshold", current.config.threshold, (value) => { current.config.threshold = Number(value); }, { type: "number" });
  }
  if (current.type === "approval") addField(nodeFields, "Approval prompt", current.config.prompt, (value) => { current.config.prompt = value; }, { multiline: true });
  if (current.type === "decision") addField(nodeFields, "Structured rules (JSON)", JSON.stringify(current.config.rules ?? [], null, 2), (value) => { try { current.config.rules = JSON.parse(value); } catch { showToast("Decision rules must be valid JSON.", true); } }, { multiline: true });
  inspector.append(nodeFields);
  const remove = document.createElement("button"); remove.className = "button danger"; remove.disabled = state.mode === "run"; remove.textContent = "Remove node"; remove.addEventListener("click", () => removeNode(current.id)); inspector.append(remove);
};

const renderValidation = () => {
  const result = validateLoopDefinition(state.definition);
  const light = $("#validation-light"); const validationTitle = $("#validation-title"); const count = $("#validation-count"); const list = $("#validation-list");
  light.classList.toggle("error", Boolean(result.errors.length)); validationTitle.textContent = result.errors.length ? "STRUCTURE BLOCKED" : "STRUCTURE READY"; count.textContent = `${result.errors.length} errors · ${result.warnings.length} warnings`;
  list.replaceChildren();
  for (const message of result.errors) { const item = document.createElement("span"); item.className = "error"; item.textContent = `✕ ${message}`; list.append(item); }
  for (const message of result.warnings) { const item = document.createElement("span"); item.className = "warning"; item.textContent = `! ${message}`; list.append(item); }
  if (!result.errors.length && !result.warnings.length) { const item = document.createElement("span"); item.textContent = "All safety checks passed."; list.append(item); }
  return result;
};

const renderAll = () => { renderMode(); renderGraph(); renderStatus(); renderInspector(); renderValidation(); };

const refreshPicker = async () => {
  try { state.saved = await fetch("/api/loops").then((response) => response.ok ? response.json() : []); } catch { state.saved = []; }
  picker.replaceChildren();
  const templatesGroup = document.createElement("optgroup"); templatesGroup.label = "Templates";
  for (const name of Object.keys(templates)) templatesGroup.append(new Option(templates[name].name, `template:${name}`));
  const savedGroup = document.createElement("optgroup"); savedGroup.label = "Saved Loop Files";
  for (const name of state.saved) savedGroup.append(new Option(name, `saved:${name}`));
  picker.append(templatesGroup, savedGroup);
};

const refreshScenarios = async () => {
  let scenarios = [];
  try { scenarios = await fetch("/api/scenarios").then((response) => response.ok ? response.json() : []); } catch { scenarios = []; }
  scenarioPicker.replaceChildren(...scenarios.map((name) => new Option(name.replaceAll("-", " "), name)));
};

const refreshHistory = async () => {
  try {
    const [campaigns, runs] = await Promise.all([fetch("/api/test-campaigns").then((response) => response.json()), fetch("/api/baseline-runs").then((response) => response.json())]);
    state.history = [...campaigns.map((item) => ({ ...item, kind: "campaign" })), ...runs.map((item) => ({ ...item, kind: "run" }))].sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  } catch { state.history = []; }
  historyPicker.replaceChildren(...state.history.map((item) => new Option(`${item.kind === "campaign" ? item.scenarioName : "Run"} · ${item.status}${item.terminal ? `/${item.terminal}` : ""}`, `${item.kind}:${item.id}`)));
  historyButton.disabled = !historyPicker.value;
};

historyButton.addEventListener("click", async () => {
  const [kind, id] = historyPicker.value.split(":");
  const response = await fetch(`/api/${kind === "campaign" ? "test-campaigns" : "baseline-runs"}/${id}`);
  if (!response.ok) return showToast("Historical evidence could not be read.", true);
  const evidence = await response.json();
  if (kind === "campaign") { state.campaign = evidence; state.definition = evidence.definition; state.run = evidence.scenario?.trials?.at(-1) ?? evidence.baseline; }
  else { state.campaign = null; state.run = evidence; }
  state.selectedNode = null; state.mode = "run"; renderAll();
});

picker.addEventListener("change", async () => {
  if (state.mode === "run") return;
  const [kind, name] = picker.value.split(":");
  state.definition = kind === "template" ? structuredClone(templates[name]) : await fetch(`/api/loops/${name}`).then((response) => response.json());
  state.selectedNode = null; state.connectFrom = null; renderAll();
});

$("#new-loop").addEventListener("click", () => { state.definition = blankLoopDefinition(); state.selectedNode = null; state.connectFrom = null; renderAll(); });
$("#save-loop").addEventListener("click", async () => {
  const result = renderValidation();
  if (result.errors.length) return showToast("Resolve structural errors before saving.", true);
  const name = slug(state.definition.name);
  const response = await fetch(`/api/loops/${name}`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(state.definition) });
  if (!response.ok) return showToast("Loop File could not be saved.", true);
  await refreshPicker(); picker.value = `saved:${name}`; showToast(`${name}.yaml saved locally.`);
});

const pollBaselineRun = async (id) => {
  const response = await fetch(`/api/baseline-runs/${id}`);
  if (!response.ok) return showToast("Baseline Run could not be read.", true);
  state.run = await response.json();
  renderAll();
  if (state.run.status !== "completed") window.setTimeout(() => pollBaselineRun(id), 350);
};

runButton.addEventListener("click", async () => {
  if (state.mode === "run") {
    if (state.run?.status === "completed") { state.mode = "edit"; renderAll(); }
    return;
  }
  if (renderValidation().errors.length) return showToast("Resolve structural errors before running.", true);
  const response = await fetch("/api/baseline-runs", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ definition: state.definition }) });
  if (!response.ok) return showToast("Baseline Run could not start.", true);
  state.mode = "run";
  state.campaign = null;
  state.run = { ...(await response.json()), status: "starting", events: [] };
  renderAll();
  pollBaselineRun(state.run.id);
});

const pollTestCampaign = async (id) => {
  const response = await fetch(`/api/test-campaigns/${id}`);
  if (!response.ok) return showToast("Test Campaign could not be read.", true);
  state.campaign = await response.json();
  state.run = state.campaign.scenario?.trials?.at(-1) ?? { status: state.campaign.status, events: state.campaign.events ?? [] };
  renderAll();
  if (state.campaign.status !== "completed") window.setTimeout(() => pollTestCampaign(id), 350);
  else refreshHistory();
};

campaignButton.addEventListener("click", async () => {
  if (state.mode === "run") {
    if (state.campaign?.status === "completed") { state.mode = "edit"; state.campaign = null; renderAll(); }
    return;
  }
  if (renderValidation().errors.length) return showToast("Resolve structural errors before running.", true);
  if (!scenarioPicker.value) return showToast("No Test Scenario is available.", true);
  const scenarioResponse = await fetch(`/api/scenarios/${scenarioPicker.value}`);
  if (!scenarioResponse.ok) return showToast("Test Scenario could not be read.", true);
  const scenario = await scenarioResponse.json();
  const response = await fetch("/api/test-campaigns", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ definition: state.definition, scenario }) });
  if (!response.ok) return showToast("Test Campaign could not start.", true);
  state.mode = "run";
  state.campaign = { ...(await response.json()), status: "running", events: [] };
  state.run = { status: "running", events: [] };
  renderAll();
  pollTestCampaign(state.campaign.id);
});

document.querySelectorAll<HTMLElement>("[data-node-type]").forEach((button) => button.addEventListener("click", () => {
  if (state.mode === "run") return;
  const type = button.dataset.nodeType;
  const id = `${type}-${crypto.randomUUID().slice(0, 8)}`;
  const offset = state.definition.nodes.length * 27;
  state.definition.nodes.push({ id, type, label: labels[type], x: 240 + (offset % 360), y: 170 + (offset % 400), config: structuredClone(defaults[type] ?? {}) });
  state.selectedNode = id; renderAll();
}));

document.addEventListener("keydown", (event) => {
  if (state.mode === "run") return;
  if (event.key !== "Delete" || ["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement.tagName)) return;
  const current = nodeById(state.selectedNode); if (!current) return;
  removeNode(current.id);
});
await refreshPicker();
await refreshScenarios();
await refreshHistory();
picker.value = "template:fix-until-tests-pass";
renderAll();
