---
status: accepted
---

# Use an append-only run context

Nodes receive one typed Run Context and append evidence rather than passing arbitrary mutable JSON. This sacrifices n8n-style data flexibility but preserves the complete causal history required for convergence detection and trustworthy diagnosis.
