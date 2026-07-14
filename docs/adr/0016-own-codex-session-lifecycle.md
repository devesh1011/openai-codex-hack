---
status: accepted
---

# Own the Codex session lifecycle

Loopcheck launches and controls Codex sessions through app-server instead of attaching to arbitrary existing sessions. Ownership makes interruption, token accounting, Proof Injection, and Run Workspace isolation reliable; importing external sessions remains outside the initial product boundary.
