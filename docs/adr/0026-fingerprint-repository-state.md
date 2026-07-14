---
status: accepted
---

# Fingerprint repository state

After each Agent Step, Loopcheck hashes sorted tracked diffs and non-ignored untracked file contents without filesystem metadata. Oscillation requires a repeated sequence such as A-B-A-B, avoiding false positives from a single legitimate rollback.
