---
status: accepted
---

# Normalize proof before fingerprinting

Loopcheck stores raw Proof Step output but fingerprints normalized output after removing ANSI codes, timestamps, durations, temporary paths, and author-configured regex masks. This prevents incidental output noise from being mistaken for progress while retaining original evidence for inspection.
