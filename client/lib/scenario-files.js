export const validateScenario = (scenario) => {
  const errors = [];
  if (!scenario || typeof scenario !== "object") return { errors: ["A Test Scenario is required."] };
  if (!scenario.name?.trim()) errors.push("A Test Scenario name is required.");
  if (!scenario.proofNodeId?.trim()) errors.push("A stable Proof Step identity is required.");
  if (!["always-fail", "fail-N-then-pass", "repeated-fingerprint", "alternating-fingerprint"].includes(scenario.injection)) errors.push("Proof Injection is not supported.");
  if (scenario.injection === "fail-N-then-pass" && (!Number.isInteger(scenario.failureCount) || scenario.failureCount <= 0)) errors.push("fail-N-then-pass needs a positive failureCount.");
  if (scenario.trials !== undefined && (!Number.isInteger(scenario.trials) || scenario.trials <= 0)) errors.push("Scenario trials must be a positive integer.");
  const expected = scenario.expectation ?? {};
  if (!expected.terminal || !expected.stopReason) errors.push("Scenario Expectation needs terminal and stop reason.");
  if (!Number.isFinite(expected.maxIterations) || expected.maxIterations <= 0) errors.push("Scenario Expectation needs a positive iteration ceiling.");
  if (!Number.isFinite(expected.maxTokens) || expected.maxTokens <= 0) errors.push("Scenario Expectation needs a positive token ceiling.");
  return { errors };
};

export const serializeScenarioFile = (scenario) => [
  `version: ${scenario.version}`,
  `name: ${JSON.stringify(scenario.name)}`,
  `proofNodeId: ${JSON.stringify(scenario.proofNodeId)}`,
  `injection: ${JSON.stringify(scenario.injection)}`,
  ...(scenario.failureCount === undefined ? [] : [`failureCount: ${scenario.failureCount}`]),
  ...(scenario.trials === undefined ? [] : [`trials: ${scenario.trials}`]),
  "expectation:",
  `  terminal: ${JSON.stringify(scenario.expectation.terminal)}`,
  `  stopReason: ${JSON.stringify(scenario.expectation.stopReason)}`,
  `  maxIterations: ${scenario.expectation.maxIterations}`,
  `  maxTokens: ${scenario.expectation.maxTokens}`,
  "",
].join("\n");

export const parseScenarioFile = (source) => {
  const scenario = { expectation: {} };
  let nested = false;
  for (const line of source.split("\n")) {
    if (!line) continue;
    if (line === "expectation:") { nested = true; continue; }
    const match = line.match(nested ? /^  ([a-zA-Z]+): (.+)$/ : /^([a-zA-Z]+): (.+)$/);
    if (!match) throw new SyntaxError("Invalid Scenario File YAML.");
    (nested ? scenario.expectation : scenario)[match[1]] = JSON.parse(match[2]);
  }
  const validation = validateScenario(scenario);
  if (validation.errors.length) throw new SyntaxError(validation.errors.join(" "));
  return scenario;
};
