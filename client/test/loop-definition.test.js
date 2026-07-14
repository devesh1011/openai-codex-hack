import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { templates, validateLoopDefinition } from "../public/model.js";
import { createLoopcheckServer } from "../server.js";

test("Loop Author can save and reopen every valid template", async (t) => {
  for (const [name, definition] of Object.entries(templates)) {
    assert.deepEqual(validateLoopDefinition(definition).errors, [], name);
  }

  const loopDirectory = await mkdtemp(path.join(tmpdir(), "loopcheck-"));
  const server = createLoopcheckServer({ loopDirectory });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await rm(loopDirectory, { recursive: true, force: true });
  });

  const address = server.address();
  const origin = `http://127.0.0.1:${address.port}`;
  const edited = structuredClone(templates["fix-until-tests-pass"]);
  edited.name = "authentication-loop";
  edited.nodes.find((node) => node.type === "agent").config.prompt =
    "Fix authentication without changing public behavior.";

  const save = await fetch(`${origin}/api/loops/authentication-loop`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(edited),
  });
  assert.equal(save.status, 204);

  const loopFile = await readFile(path.join(loopDirectory, "authentication-loop.yaml"), "utf8");
  assert.match(loopFile, /^name: "authentication-loop"$/m);
  assert.match(loopFile, /^nodes:$/m);

  const reopen = await fetch(`${origin}/api/loops/authentication-loop`);
  assert.equal(reopen.status, 200);
  assert.deepEqual(await reopen.json(), edited);

  const unsafe = structuredClone(edited);
  unsafe.bounds.tokens = 0;
  const rejected = await fetch(`${origin}/api/loops/unsafe-loop`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(unsafe),
  });
  assert.equal(rejected.status, 422);
  assert.match((await rejected.json()).errors.join("\n"), /token bound/i);
});

test("unsafe Loop Definitions are blocked with actionable errors", async () => {
  const invalid = structuredClone(templates["fix-until-tests-pass"]);
  invalid.bounds.tokens = 0;
  invalid.edges.push({ id: "broken", from: "missing", to: "success" });
  invalid.nodes.push({
    id: "unreachable-error",
    type: "run-error",
    label: "Run Error",
    x: 0,
    y: 0,
    config: {},
  });
  invalid.edges = invalid.edges.filter((edge) => edge.from !== "proof");
  invalid.edges.push({ id: "skip-proof", from: "agent", to: "success" });

  const messages = validateLoopDefinition(invalid).errors.join("\n");
  assert.match(messages, /token bound/i);
  assert.match(messages, /missing node/i);
  assert.match(messages, /unreachable terminal/i);
  assert.match(messages, /success.*proof/i);
});

test("every cycle requires proof and paths to Success and Safe Stop", () => {
  const invalid = structuredClone(templates["fix-until-tests-pass"]);
  invalid.nodes.push(
    { id: "agent-2", type: "agent", label: "Agent 2", x: 0, y: 0, config: {} },
    { id: "decision-2", type: "decision", label: "Decision 2", x: 0, y: 0, config: {} },
  );
  invalid.edges.push(
    { id: "enter-cycle", from: "start", to: "agent-2" },
    { id: "cycle-a", from: "agent-2", to: "decision-2" },
    { id: "cycle-b", from: "decision-2", to: "agent-2" },
  );

  const messages = validateLoopDefinition(invalid).errors.join("\n");
  assert.match(messages, /cycle.*proof/i);
  assert.match(messages, /cycle.*Success/i);
  assert.match(messages, /cycle.*Safe Stop/i);
});

test("failed proof cannot route automatically to Success", () => {
  const invalid = structuredClone(templates["fix-until-tests-pass"]);
  invalid.edges.find((edge) => edge.id === "route-success").when = "proof.fail";

  assert.match(
    validateLoopDefinition(invalid).errors.join("\n"),
    /Success.*deterministic Proof Result or Approval/i,
  );
});
