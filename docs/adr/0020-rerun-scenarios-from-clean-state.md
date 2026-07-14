---
status: accepted
---

# Rerun scenarios from clean state

Historical runs are inspectable, but rerunning creates a fresh Run Workspace and executes the complete Test Scenario. Loopcheck does not resume from an arbitrary node because hidden Codex context and repository state would make such replay appear more reproducible than it is.
