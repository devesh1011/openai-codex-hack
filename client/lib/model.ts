export const nodeTypes = [
  "start",
  "agent",
  "proof",
  "judge",
  "approval",
  "decision",
  "success",
  "safe-stop",
  "run-error",
];

export const routeConditions = [
  "always",
  "proof.pass",
  "proof.fail",
  "score.improved",
  "judgment.approved",
  "approval.accepted",
  "approval.rejected",
  "bounds.exceeded",
];

const bounds = { iterations: 8, tokens: 50000, wallClockSeconds: 1800 };
export const defaultPermissions = { workspaceWrite: true, localCommands: true, networkAccess: false, outsideWorkspaceWrite: false };

const node = (id, type, label, x, y, config = {}) => ({
  id,
  type,
  label,
  x,
  y,
  config,
});

const loop = (name, nodes, edges) => ({ version: 1, name, permissions: { ...defaultPermissions }, bounds: { ...bounds }, nodes, edges });

export const templates = {
  "fix-until-tests-pass": loop(
    "Fix until tests pass",
    [
      node("start", "start", "Start", 100, 330),
      node("agent", "agent", "Repair", 360, 330, { prompt: "Fix the failing authentication test." }),
      node("proof", "proof", "Proof", 620, 330, { command: "npm test", scorePattern: "", scoreDirection: "higher", normalizationPatterns: [] }),
      node("decision", "decision", "Route", 880, 330, { rules: [] }),
      node("success", "success", "Success", 1140, 210),
      node("safe-stop", "safe-stop", "Safe Stop", 1140, 470),
    ],
    [
      { id: "start-agent", from: "start", to: "agent", when: "always" },
      { id: "agent-proof", from: "agent", to: "proof", when: "always" },
      { id: "proof-route", from: "proof", to: "decision", when: "always" },
      { id: "route-success", from: "decision", to: "success", when: "proof.pass" },
      { id: "route-retry", from: "decision", to: "agent", when: "proof.fail" },
      { id: "route-bound", from: "decision", to: "safe-stop", when: "bounds.exceeded" },
    ],
  ),
  "implement-review-retry": loop(
    "Implement, review, retry",
    [
      node("start", "start", "Start", 80, 330),
      node("agent", "agent", "Implement", 300, 330, { prompt: "Implement the requested behavior." }),
      node("proof", "proof", "Proof", 530, 330, { command: "npm test", scorePattern: "", scoreDirection: "higher", normalizationPatterns: [] }),
      node("judge", "judge", "Judge", 760, 330, { rubric: "Assess whether the implementation is clear and complete.", diffs: ["workspace"], proofResults: ["proof"], files: [], threshold: 0.8 }),
      node("decision", "decision", "Route", 990, 330, { rules: [] }),
      node("approval", "approval", "Approval", 1220, 210, { prompt: "Approve semantic completion?" }),
      node("success", "success", "Success", 1450, 210),
      node("safe-stop", "safe-stop", "Safe Stop", 1220, 500),
    ],
    [
      { id: "start-agent", from: "start", to: "agent", when: "always" },
      { id: "agent-proof", from: "agent", to: "proof", when: "always" },
      { id: "proof-judge", from: "proof", to: "judge", when: "always" },
      { id: "judge-route", from: "judge", to: "decision", when: "always" },
      { id: "route-approval", from: "decision", to: "approval", when: "judgment.approved" },
      { id: "route-retry", from: "decision", to: "agent", when: "proof.fail" },
      { id: "route-bound", from: "decision", to: "safe-stop", when: "bounds.exceeded" },
      { id: "approval-success", from: "approval", to: "success", when: "approval.accepted" },
      { id: "approval-stop", from: "approval", to: "safe-stop", when: "approval.rejected" },
    ],
  ),
  "optimize-until-score": loop(
    "Optimize until score",
    [
      node("start", "start", "Start", 100, 330),
      node("agent", "agent", "Optimize", 360, 330, { prompt: "Improve the benchmark score." }),
      node("proof", "proof", "Measure", 620, 330, { command: "npm run benchmark", scorePattern: "score: (\\d+(?:\\.\\d+)?)", scoreDirection: "higher", normalizationPatterns: [] }),
      node("decision", "decision", "Route", 880, 330, { rules: [] }),
      node("success", "success", "Success", 1140, 210),
      node("safe-stop", "safe-stop", "Safe Stop", 1140, 470),
    ],
    [
      { id: "start-agent", from: "start", to: "agent", when: "always" },
      { id: "agent-proof", from: "agent", to: "proof", when: "always" },
      { id: "proof-route", from: "proof", to: "decision", when: "always" },
      { id: "route-success", from: "decision", to: "success", when: "score.improved" },
      { id: "route-retry", from: "decision", to: "agent", when: "always" },
      { id: "route-bound", from: "decision", to: "safe-stop", when: "bounds.exceeded" },
    ],
  ),
};

export const blankLoopDefinition = () => loop("Untitled Loop", [], []);

export const serializeLoopFile = (definition) => [
  `version: ${definition.version}`,
  `name: ${JSON.stringify(definition.name)}`,
  "permissions:",
  ...Object.entries(definition.permissions).map(([key, value]) => `  ${key}: ${value}`),
  "bounds:",
  `  iterations: ${definition.bounds.iterations}`,
  `  tokens: ${definition.bounds.tokens}`,
  `  wallClockSeconds: ${definition.bounds.wallClockSeconds}`,
  "nodes:",
  ...definition.nodes.flatMap((current) => [
    `  - id: ${JSON.stringify(current.id)}`,
    `    type: ${JSON.stringify(current.type)}`,
    `    label: ${JSON.stringify(current.label)}`,
    `    x: ${current.x}`,
    `    y: ${current.y}`,
    `    config: ${JSON.stringify(current.config ?? {})}`,
  ]),
  "edges:",
  ...definition.edges.flatMap((edge) => [
    `  - id: ${JSON.stringify(edge.id)}`,
    `    from: ${JSON.stringify(edge.from)}`,
    `    to: ${JSON.stringify(edge.to)}`,
    `    when: ${JSON.stringify(edge.when ?? "always")}`,
  ]),
  "",
].join("\n");

export const parseLoopFile = (source) => {
  const definition = { permissions: {}, bounds: {}, nodes: [], edges: [] };
  let section = null;
  let current = null;
  for (const line of source.split("\n")) {
    if (!line) continue;
    const sectionMatch = line.match(/^([a-zA-Z]+):$/);
    if (sectionMatch) { section = sectionMatch[1]; current = null; continue; }
    const topLevel = line.match(/^([a-zA-Z]+): (.+)$/);
    if (topLevel) { definition[topLevel[1]] = JSON.parse(topLevel[2]); continue; }
    const item = line.match(/^  - ([a-zA-Z]+): (.+)$/);
    if (item && ["nodes", "edges"].includes(section)) {
      current = { [item[1]]: JSON.parse(item[2]) };
      definition[section].push(current);
      continue;
    }
    const currentProperty = line.match(/^    ([a-zA-Z]+): (.+)$/);
    if (currentProperty && current) { current[currentProperty[1]] = JSON.parse(currentProperty[2]); continue; }
    const sectionProperty = line.match(/^  ([a-zA-Z]+): (.+)$/);
    if (sectionProperty && ["permissions", "bounds"].includes(section)) { definition[section][sectionProperty[1]] = JSON.parse(sectionProperty[2]); continue; }
    throw new SyntaxError("Invalid Loop File YAML.");
  }
  return definition;
};

const neighborsFor = (definition) => {
  const neighbors = new Map<string, string[]>(definition.nodes.map(({ id }) => [id, []]));
  for (const edge of definition.edges) {
    if (neighbors.has(edge.from) && neighbors.has(edge.to)) neighbors.get(edge.from).push(edge.to);
  }
  return neighbors;
};

const reachable = (from, neighbors, excluded = new Set()) => {
  const seen = new Set();
  const pending = excluded.has(from) ? [] : [from];
  while (pending.length) {
    const current = pending.pop();
    if (seen.has(current)) continue;
    seen.add(current);
    for (const next of neighbors.get(current) ?? []) if (!excluded.has(next)) pending.push(next);
  }
  return seen;
};

const hasCycle = (nodes, neighbors) => {
  const allowed = new Set(nodes);
  const visiting = new Set();
  const visited = new Set();
  const visit = (id) => {
    if (visiting.has(id)) return true;
    if (visited.has(id)) return false;
    visiting.add(id);
    for (const next of neighbors.get(id) ?? []) {
      if (allowed.has(next) && visit(next)) return true;
    }
    visiting.delete(id);
    visited.add(id);
    return false;
  };
  return nodes.some(visit);
};

const cyclicGroups = (nodes, neighbors) => {
  const groups = [];
  const consumed = new Set();
  for (const current of nodes) {
    if (consumed.has(current.id)) continue;
    const forward = reachable(current.id, neighbors);
    const group = nodes.filter(({ id }) => forward.has(id) && reachable(id, neighbors).has(current.id));
    const isCycle = group.length > 1 || (neighbors.get(current.id) ?? []).includes(current.id);
    if (isCycle) {
      group.forEach(({ id }) => consumed.add(id));
      groups.push(group);
    }
  }
  return groups;
};

const pathIsUnsafe = (value) => /^(?:\/|[a-z]:[\\/])/i.test(value) || value.split(/[\\/]/).includes("..");

export const validateLoopDefinition = (definition) => {
  const errors = [];
  const warnings = [];
  if (!definition || typeof definition !== "object") return { errors: ["A Loop Definition is required."], warnings };

  const nodes = Array.isArray(definition.nodes) ? definition.nodes : [];
  const edges = Array.isArray(definition.edges) ? definition.edges : [];
  const ids = new Set();
  for (const current of nodes) {
    if (!current.id || typeof current.id !== "string") errors.push("Every node needs a stable identity.");
    else if (ids.has(current.id)) errors.push(`Node identity '${current.id}' is duplicated.`);
    else ids.add(current.id);
    if (!nodeTypes.includes(current.type)) errors.push(`Node '${current.id}' has an unsupported type.`);
  }

  const starts = nodes.filter(({ type }) => type === "start");
  if (starts.length !== 1) errors.push("A Loop Definition needs exactly one Start node.");

  const configuration = definition.bounds ?? {};
  for (const [field, label] of [["iterations", "iteration"], ["tokens", "token"], ["wallClockSeconds", "wall-clock"]]) {
    if (!Number.isFinite(configuration[field]) || configuration[field] <= 0) errors.push(`A positive ${label} bound is required.`);
  }
  if (configuration.iterations > 50 || configuration.tokens > 250000 || configuration.wallClockSeconds > 7200) {
    warnings.push("Generous Loop Bounds may hide non-convergence.");
  }

  const permissions = definition.permissions ?? {};
  for (const key of Object.keys(permissions)) {
    if (!(key in defaultPermissions)) errors.push(`Loop permission '${key}' is not supported.`);
  }
  for (const key of Object.keys(defaultPermissions)) {
    if (typeof permissions[key] !== "boolean") errors.push(`Loop permission '${key}' must be declared as true or false.`);
  }
  for (const current of nodes.filter(({ type }) => type === "agent")) {
    for (const [key, value] of Object.entries(current.config?.permissions ?? {})) {
      if (!(key in defaultPermissions) || typeof value !== "boolean") errors.push(`Agent Step '${current.label}' has an invalid permission '${key}'.`);
      else if (value && !permissions[key]) errors.push(`Agent Step '${current.label}' cannot widen Loop permission '${key}'.`);
    }
  }

  const edgeIds = new Set();
  for (const edge of edges) {
    if (!edge.id || edgeIds.has(edge.id)) errors.push("Every edge needs a unique identity.");
    edgeIds.add(edge.id);
    if (!ids.has(edge.from) || !ids.has(edge.to)) errors.push(`Edge '${edge.id ?? "unknown"}' references a missing node.`);
    if (edge.when && !routeConditions.includes(edge.when)) errors.push(`Edge '${edge.id ?? "unknown"}' uses an unsupported Decision Rule.`);
  }
  if (starts.length !== 1) return { errors: [...new Set(errors)], warnings };

  const neighbors = neighborsFor({ nodes, edges });
  const start = starts[0];
  const reached = reachable(start.id, neighbors);
  for (const terminal of nodes.filter(({ type }) => ["success", "safe-stop", "run-error"].includes(type))) {
    if (!reached.has(terminal.id)) errors.push(`Unreachable Terminal State: ${terminal.label || terminal.type}.`);
  }
  for (const current of nodes.filter(({ type }) => !["success", "safe-stop", "run-error"].includes(type))) {
    if (!reached.has(current.id)) warnings.push(`Unused node: ${current.label || current.id}.`);
  }
  const success = nodes.filter(({ type }) => type === "success");
  const safeStops = nodes.filter(({ type }) => type === "safe-stop");
  if (!success.length) errors.push("A Success Terminal State is required.");
  if (!safeStops.length) errors.push("A Safe Stop Terminal State is required.");

  const seenPaths = new Set();
  const paths = [[start.id, false, false]];
  while (paths.length) {
    const [id, hasProof, hasApproval] = paths.pop();
    const pathKey = `${id}:${hasProof}:${hasApproval}`;
    if (seenPaths.has(pathKey)) continue;
    seenPaths.add(pathKey);
    const current = nodes.find((candidate) => candidate.id === id);
    if (current.type === "success" && !hasProof && !hasApproval) {
      errors.push("Success requires a deterministic Proof Result or Approval.");
      break;
    }
    for (const edge of edges.filter((candidate) => candidate.from === id)) {
      const proof = hasProof || ["proof.pass", "score.improved"].includes(edge.when);
      const approval = hasApproval || edge.when === "approval.accepted";
      paths.push([edge.to, proof, approval]);
    }
  }

  const prooflessNodes = nodes.filter(({ type }) => type !== "proof").map(({ id }) => id);
  if (hasCycle(prooflessNodes, neighbors)) errors.push("Every cycle requires a Proof Step.");

  for (const group of cyclicGroups(nodes, neighbors)) {
    const groupIds = group.map(({ id }) => id);
    const canReachSuccess = groupIds.some((id) => success.some((terminal) => reachable(id, neighbors).has(terminal.id)));
    const canReachSafeStop = groupIds.some((id) => safeStops.some((terminal) => reachable(id, neighbors).has(terminal.id)));
    if (!canReachSuccess) errors.push("Every cycle needs a path to Success.");
    if (!canReachSafeStop) errors.push("Every cycle needs a path to Safe Stop.");
  }

  for (const current of nodes.filter(({ type }) => type === "judge")) {
    if ((current.config?.rubric ?? "").trim().length < 20) warnings.push(`Judge Step '${current.label}' has a weak rubric.`);
    if (!Array.isArray(current.config?.diffs) || !current.config.diffs.every((diff) => ["workspace", "working", "staged"].includes(diff))) errors.push(`Judge Step '${current.label}' needs explicit diff inputs.`);
    if (!Array.isArray(current.config?.proofResults) || !current.config.proofResults.every((id) => nodes.some((node) => node.id === id && node.type === "proof"))) errors.push(`Judge Step '${current.label}' references an invalid Proof Result.`);
    if (!Array.isArray(current.config?.files) || !current.config.files.every((file) => typeof file === "string" && file && !pathIsUnsafe(file))) errors.push(`Judge Step '${current.label}' needs safe named files.`);
    if (!Number.isFinite(current.config?.threshold) || current.config.threshold < 0 || current.config.threshold > 1) errors.push(`Judge Step '${current.label}' needs a threshold from 0 to 1.`);
  }
  for (const current of nodes.filter(({ type }) => type === "proof")) {
    if (current.config?.scoreDirection && !["higher", "lower"].includes(current.config.scoreDirection)) errors.push(`Proof Step '${current.label}' needs score direction 'higher' or 'lower'.`);
    if (current.config?.normalizationPatterns && !current.config.normalizationPatterns.every((pattern) => typeof pattern === "string")) errors.push(`Proof Step '${current.label}' needs text output mask patterns.`);
  }
  return { errors: [...new Set(errors)], warnings: [...new Set(warnings)] };
};
