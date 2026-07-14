---
status: accepted
---

# Promote results with git commits

Loopcheck packages a Promotable Diff as a commit inside its Run Workspace and offers an explicit cherry-pick action. It never writes directly into the active checkout, preserving user changes and making promotion reversible through normal git operations.
