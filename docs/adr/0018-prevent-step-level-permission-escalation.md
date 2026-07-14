---
status: accepted
---

# Prevent step-level permission escalation

Each Loop File declares a permission ceiling for its Codex sessions, defaulting to Run Workspace access, local commands, and no network. Agent Steps may narrow that ceiling but cannot widen it, preventing graph structure or model output from silently escalating authority.

Requests for additional permission pause the Preflight Run as Needs Review and are reported as human dependencies rather than auto-approved.
