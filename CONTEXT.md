# Coding Loop Testing

Language for visually authoring and resilience-testing coding-agent loops.

## Language

**Loop Author**:
A developer who creates and tests Codex loops before trusting them with extended execution.
_Avoid_: User, workflow builder, administrator

**Loop Definition**:
A user-authored executable graph specifying repeated agent work, verification, and stopping decisions.
_Avoid_: Workflow, automation

**Loop File**:
The version-controlled YAML representation of a Loop Definition edited through the Loop Canvas.
_Avoid_: Workflow JSON, database record

**Loop Canvas**:
The visual surface where users create a Loop Definition and inspect its execution.
_Avoid_: Workflow Canvas, dashboard

**Test Scenario**:
Controlled conditions used to test whether a Loop Definition completes, recovers, or stops safely.
_Avoid_: Workflow, test case

**Scenario File**:
The version-controlled YAML representation of a reusable Test Scenario referenced by Loop Files.
_Avoid_: Fixture, inline scenario

**Scenario Expectation**:
Explicit required terminal state, stop reason, and consumption ceilings that determine whether a Test Scenario passes.
_Avoid_: GPT verdict, resilience score

**Scenario Trial**:
One independent Preflight Run of a Test Scenario in a fresh Run Workspace. A scenario passes only when all configured trials satisfy its Scenario Expectation.
_Avoid_: Retry, repetition

**Proof Injection**:
A Test Scenario rule that replaces Proof Results to exercise loop stopping and recovery behavior.
_Avoid_: Mock, fault node

**Preflight Run**:
Execution of a Loop Definition against a Test Scenario before unattended use.
_Avoid_: Production run, simulation

**Baseline Run**:
A Preflight Run without Proof Injection that establishes the Loop Definition's normal behavior.
_Avoid_: Control run, normal run

**Assisted Run**:
A Preflight Run where the Loop Author supplies permission, clarification, approval, or steering. It remains diagnostic and cannot satisfy a Scenario Expectation.
_Avoid_: Human-in-the-loop run, passing run

**Test Campaign**:
A Baseline Run plus selected Test Scenario runs used to compare completion, recovery, consumption, and stopping behavior.
_Avoid_: Test suite, batch run

**Run Workspace**:
An isolated git worktree where a Preflight Run may modify code without touching the Loop Author's active checkout.
_Avoid_: Sandbox, repository

**Promotable Diff**:
The optional application-code result of a successful, unassisted Baseline Run. Injected, failed, and Assisted Run diffs are evidence only.
_Avoid_: Scenario diff, generated patch

**Run Context**:
The typed, append-only record carried through a Preflight Run containing its goal, iteration, evidence, convergence signals, remaining bounds, and Run Workspace reference.
_Avoid_: Node payload, workflow state

**Non-convergence**:
A loop continues consuming iterations without producing new proof or a stable change toward a Terminal State.
_Avoid_: Stuck, hung, failed

**Diagnosis**:
An evidence-backed GPT explanation of why a Scenario Trial missed its expectation. It may recommend changes but cannot alter campaign results.
_Avoid_: Judgment, verdict, root cause fact

**Hardening Proposal**:
A reviewable Loop File diff suggested from a Diagnosis and accepted or rejected by the Loop Author before another Test Campaign.
_Avoid_: Auto-fix, agent patch

**Loop Bound**:
A mandatory hard limit on iterations, token consumption, or elapsed time for a cycle in a Loop Definition.
_Avoid_: Timeout, budget node

**Agent Step**:
A Loop Definition step where Codex attempts work toward the loop goal.
_Avoid_: Agent node, task

**Proof Step**:
A Loop Definition step that produces machine-checkable evidence about the current result.
_Avoid_: Test node, validation

**Proof Result**:
Machine-checkable output from a Proof Step: pass/fail status, normalized fingerprint, and optionally a scalar score. Progress requires a pass or improved score; a changed fingerprint indicates only a new state.
_Avoid_: Test output, agent judgment

**Observed Proof Result**:
The Proof Result produced by executing the real Proof Step before scenario injection.
_Avoid_: Actual result, baseline result

**Effective Proof Result**:
The Proof Result passed to the loop after a Test Scenario optionally replaces the observed result.
_Avoid_: Injected result, fake result

**Judge Step**:
A Loop Definition step where GPT applies a rubric and returns an advisory score, evidence, and confidence. It cannot independently produce a successful Terminal State.
_Avoid_: Proof Step, GPT verifier

**Judgment**:
Structured advisory output from a Judge Step containing score, evidence, confidence, and a normalized fingerprint.
_Avoid_: Proof Result, verdict

**Approval Step**:
A Loop Definition step where the Loop Author accepts or rejects evidence that cannot be completed deterministically.
_Avoid_: Manual gate, human-in-the-loop

**Needs Review**:
A paused execution state awaiting human permission, clarification, or approval because the loop cannot proceed or finish autonomously.
_Avoid_: Success, failed

**Decision Step**:
A Loop Definition step that routes execution using evidence from a Proof Step.
_Avoid_: Condition node, router

**Decision Rule**:
A structured predicate over Proof Results, Judgments, Non-convergence signals, or Loop Bounds that selects an outgoing path.
_Avoid_: Expression, script, natural-language condition

**Terminal State**:
An explicit final outcome: Success, Safe Stop, or Run Error.
_Avoid_: End node, completion, Needs Review

**Success**:
A Terminal State reached after deterministic proof passes or the Loop Author approves a Judgment.
_Avoid_: Done, completed

**Safe Stop**:
A Terminal State reached when a bound or Non-convergence policy ends execution without claiming the goal was achieved.
_Avoid_: Failed, cancelled

**Run Error**:
A Terminal State indicating Loopcheck could not complete the Preflight Run, leaving its result inconclusive.
_Avoid_: Safe Stop, loop failure
