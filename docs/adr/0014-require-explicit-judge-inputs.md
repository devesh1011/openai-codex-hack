---
status: accepted
---

# Require explicit GPT Judge inputs

Each Judge Step declares the diff, Proof Results, and named files it may send for evaluation, and the UI previews that payload. Loopcheck never submits the complete trace or workspace implicitly, limiting exposure while keeping semantic judgment useful.
