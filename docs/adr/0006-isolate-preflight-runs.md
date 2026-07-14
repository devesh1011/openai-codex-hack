---
status: accepted
---

# Isolate every preflight run

Each Preflight Run executes in a temporary git worktree rather than the Loop Author's active checkout. Its diff remains inspectable and optionally applicable, while disposal is the default, preventing resilience tests from contaminating real work.
