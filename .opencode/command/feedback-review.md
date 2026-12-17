---
description: Triage the user-feedback queue and route fixes to section agents
agent: team-lead
---

Run the feedback loop for KB-CHAT:

1. Delegate intake to the `feedback` agent: pull new in-app feedback (admin API) and GitHub issues since the last ledger entry, dedupe, classify (category, section, severity S1–S4), and record assignments in `.opencode/TEAM.md`.
2. For each TRIAGED bug at S1/S2, immediately delegate the fix to the owning specialist with symptom, suspected files, and acceptance criteria. S3/S4 items: batch into a prioritized proposal for the user unless trivial.
3. When a specialist reports a fix, send it to `qa-ci` for verification evidence before marking anything FIXED.
4. Close the loop: update the ledger states (NEW → TRIAGED → ASSIGNED → FIXED → VERIFIED → CLOSED) and prepare user-facing closure notes where the channel allows (do not post/close without user approval).
5. Report: queue counts by severity/section, items routed and to whom, verifications pending/done, oldest open item, and repeat-symptom themes worth an `/improve` pass.

Extra focus (optional argument): $ARGUMENTS
