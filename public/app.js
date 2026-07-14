import { blankLoopDefinition, nodeTypes, routeConditions, templates, validateLoopDefinition } from "./model.js";

const $ = (selector) => document.querySelector(selector);
const picker = $("#definition-picker");
const canvas = $("#canvas");
const nodeLayer = $("#node-layer");
const edgeLayer = $("#edge-layer");
const inspector = $("#inspector-content");
const title = $("#canvas-title");
const status = $("#connection-status");
const toast = $("#toast");

const labels = {
  start: "Start", agent: "Agent Step", proof: "Proof Step", judge: "Judge Step", approval: "Approval Step", decision: "Decision Step", success: "Success", "safe-stop": "Safe Stop", "run-error": "Run Error",
};
const defaults = {
  agent: { prompt: "Describe the work Codex should attempt." },
  proof: { command: "npm test", scorePattern: "" },
  judge: { rubric: "Describe the semantic quality to assess.", inputs: ["diff", "proof"] },
  approval: { prompt: "Approve semantic completion?" },
  decision: { rules: [] },
};
let state = { definition: structuredClone(templates["fix-until-tests-pass"]), selectedNode: null, selectedEdge: null, connectFrom: null, saved: [] };
let toastTimer;

const nodeById = (id) => state.definition.nodes.find((node) => node.id === id);
const slug = (value) => value.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 64) || "untitled-loop";
const showToast = (message, isError = false) => {
  toast.textContent = message;
  toast.className = `toast show${isError ? " error" : ""}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.className = "toast", 2400);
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
    path.setAttribute("d", edgePath(from, to)); path.setAttribute("class", `edge${state.selectedEdge === edge.id ? " selected" : ""}`); path.setAttribute("marker-end", "url(#arrow)"); edgeLayer.append(path);
    const label = document.createElementNS("http://www.w3.org/2000/svg", "text"); label.setAttribute("x", (from.x + to.x + 174) / 2); label.setAttribute("y", (from.y + to.y) / 2 + 31); label.setAttribute("class", "edge-label"); label.textContent = edge.when ?? "always"; edgeLayer.append(label);
  }
};

const renderGraph = () => {
  title.textContent = state.definition.name;
  nodeLayer.replaceChildren();
  renderEdges();
  for (const current of state.definition.nodes) {
    const card = document.createElement("article");
    card.className = `loop-node ${current.type}${state.selectedNode === current.id ? " selected" : ""}`;
    card.style.left = `${current.x}px`; card.style.top = `${current.y}px`; card.tabIndex = 0;
    const type = document.createElement("span"); type.className = "node-type"; type.textContent = labels[current.type];
    const name = document.createElement("span"); name.className = "node-label"; name.textContent = current.label;
    const id = document.createElement("span"); id.className = "node-id"; id.textContent = current.id;
    const port = document.createElement("button"); port.className = `signal-port${state.connectFrom === current.id ? " armed" : ""}`; port.type = "button"; port.ariaLabel = `Connect from ${current.label}`;
    port.addEventListener("click", (event) => { event.stopPropagation(); state.connectFrom = state.connectFrom === current.id ? null : current.id; renderGraph(); renderStatus(); });
    card.append(type, name, id, port);
    let dragging = false; let moved = false; let offsetX = 0; let offsetY = 0;
    card.addEventListener("pointerdown", (event) => {
      if (event.target === port) return;
      dragging = true; moved = false; offsetX = event.clientX - current.x; offsetY = event.clientY - current.y; card.setPointerCapture(event.pointerId);
    });
    card.addEventListener("pointermove", (event) => {
      if (!dragging) return;
      moved = true; current.x = Math.max(0, Math.round(event.clientX - offsetX)); current.y = Math.max(0, Math.round(event.clientY - offsetY)); card.style.left = `${current.x}px`; card.style.top = `${current.y}px`; renderEdges();
    });
    card.addEventListener("pointerup", () => { dragging = false; });
    card.addEventListener("click", () => {
      if (moved) return;
      if (state.connectFrom && state.connectFrom !== current.id) {
        const exists = state.definition.edges.some((edge) => edge.from === state.connectFrom && edge.to === current.id);
        if (!exists) state.definition.edges.push({ id: `edge-${crypto.randomUUID().slice(0, 8)}`, from: state.connectFrom, to: current.id, when: "always" });
        state.connectFrom = null;
      }
      state.selectedNode = current.id; state.selectedEdge = null; renderAll();
    });
    card.addEventListener("keydown", (event) => { if (event.key === "Enter") card.click(); });
    nodeLayer.append(card);
  }
};

const renderStatus = () => {
  const from = nodeById(state.connectFrom);
  status.textContent = from ? `Signal armed from ${from.label} — select destination` : "Select a signal port to connect";
  status.classList.toggle("armed", Boolean(from));
};

const addField = (parent, label, value, onChange, { multiline = false, type = "text" } = {}) => {
  const wrap = document.createElement("div"); wrap.className = "field";
  const caption = document.createElement("label"); caption.textContent = label;
  const input = document.createElement(multiline ? "textarea" : "input"); input.type = type; input.value = value ?? "";
  input.addEventListener(multiline ? "input" : "change", () => { onChange(input.value); renderGraph(); renderValidation(); });
  wrap.append(caption, input); parent.append(wrap);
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
    select.addEventListener("change", () => { edge.when = select.value; renderGraph(); renderValidation(); });
    const remove = document.createElement("button"); remove.textContent = "×"; remove.ariaLabel = `Remove connection ${edge.id}`; remove.addEventListener("click", () => { state.definition.edges = state.definition.edges.filter((candidate) => candidate.id !== edge.id); renderAll(); });
    row.append(name, select, remove); ruleLine.append(row);
  }
  const current = nodeById(state.selectedNode);
  const divider = document.createElement("hr"); divider.className = "divider"; inspector.append(divider);
  if (!current) { const empty = document.createElement("p"); empty.className = "empty-inspector"; empty.textContent = "Select a Loop Canvas card to configure it."; inspector.append(empty); return; }
  const nodeHeading = document.createElement("h2"); nodeHeading.className = "inspector-heading"; nodeHeading.textContent = labels[current.type]; inspector.append(nodeHeading);
  const nodeFields = document.createElement("div"); nodeFields.className = "field-group";
  addField(nodeFields, "Label", current.label, (value) => { current.label = value || labels[current.type]; });
  if (current.type === "agent") addField(nodeFields, "Prompt", current.config.prompt, (value) => { current.config.prompt = value; }, { multiline: true });
  if (current.type === "proof") { addField(nodeFields, "Command", current.config.command, (value) => { current.config.command = value; }, { multiline: true }); addField(nodeFields, "Score extraction pattern", current.config.scorePattern, (value) => { current.config.scorePattern = value; }); }
  if (current.type === "judge") { addField(nodeFields, "Rubric", current.config.rubric, (value) => { current.config.rubric = value; }, { multiline: true }); addField(nodeFields, "Allowed inputs", (current.config.inputs ?? []).join(", "), (value) => { current.config.inputs = value.split(",").map((item) => item.trim()).filter(Boolean); }); }
  if (current.type === "approval") addField(nodeFields, "Approval prompt", current.config.prompt, (value) => { current.config.prompt = value; }, { multiline: true });
  if (current.type === "decision") addField(nodeFields, "Structured rules (JSON)", JSON.stringify(current.config.rules ?? [], null, 2), (value) => { try { current.config.rules = JSON.parse(value); } catch { showToast("Decision rules must be valid JSON.", true); } }, { multiline: true });
  inspector.append(nodeFields);
  const remove = document.createElement("button"); remove.className = "button danger"; remove.textContent = "Remove node"; remove.addEventListener("click", () => { state.definition.nodes = state.definition.nodes.filter((node) => node.id !== current.id); state.definition.edges = state.definition.edges.filter((edge) => edge.from !== current.id && edge.to !== current.id); state.selectedNode = null; renderAll(); }); inspector.append(remove);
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

const renderAll = () => { renderGraph(); renderStatus(); renderInspector(); renderValidation(); };

const refreshPicker = async () => {
  try { state.saved = await fetch("/api/loops").then((response) => response.ok ? response.json() : []); } catch { state.saved = []; }
  picker.replaceChildren();
  const templatesGroup = document.createElement("optgroup"); templatesGroup.label = "Templates";
  for (const name of Object.keys(templates)) templatesGroup.append(new Option(templates[name].name, `template:${name}`));
  const savedGroup = document.createElement("optgroup"); savedGroup.label = "Saved Loop Files";
  for (const name of state.saved) savedGroup.append(new Option(name, `saved:${name}`));
  picker.append(templatesGroup, savedGroup);
};

picker.addEventListener("change", async () => {
  const [kind, name] = picker.value.split(":");
  state.definition = kind === "template" ? structuredClone(templates[name]) : await fetch(`/api/loops/${name}`).then((response) => response.json());
  state.selectedNode = null; state.selectedEdge = null; state.connectFrom = null; renderAll();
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

document.querySelectorAll("[data-node-type]").forEach((button) => button.addEventListener("click", () => {
  const type = button.dataset.nodeType;
  const id = `${type}-${crypto.randomUUID().slice(0, 8)}`;
  const offset = state.definition.nodes.length * 27;
  state.definition.nodes.push({ id, type, label: labels[type], x: 240 + (offset % 360), y: 170 + (offset % 400), config: structuredClone(defaults[type] ?? {}) });
  state.selectedNode = id; renderAll();
}));

document.addEventListener("keydown", (event) => {
  if (event.key !== "Delete" || ["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement.tagName)) return;
  const current = nodeById(state.selectedNode); if (!current) return;
  state.definition.nodes = state.definition.nodes.filter((node) => node.id !== current.id);
  state.definition.edges = state.definition.edges.filter((edge) => edge.from !== current.id && edge.to !== current.id);
  state.selectedNode = null; renderAll();
});

if (!nodeTypes.length) showToast("No Loop Canvas components configured.", true);
await refreshPicker();
picker.value = "template:fix-until-tests-pass";
renderAll();
