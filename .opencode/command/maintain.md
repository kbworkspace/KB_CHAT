---
description: Full maintenance cycle — monitor all sections, triage feedback, propose improvements, assign verified fixes, update the ledger
agent: team-lead
---

Run the complete KB-CHAT maintenance cycle:

1. **Monitor** — launch all section specialists in parallel (`chats`, `status`, `calls`, `communities`, `channels`, `ai`, `settings`, `auth-security`, `android`, `qa-ci`, `devops`) with their monitor routines. Collect STATUS + findings.
2. **Feedback** — run the `feedback` agent intake: dedupe/classify new feedback and GitHub issues, update the ledger, route S1/S2 bugs to owners.
3. **Improve** — merge section findings + feedback themes into one prioritized proposal list. Auto-assign only trivial, safe, in-scope fixes (single-section, test-covered); everything else waits for user approval.
4. **Verify** — every completed fix goes through `qa-ci` (or the owning specialist's own test run, restated with exact results). No fix counts without evidence.
5. **Ledger** — update `.opencode/TEAM.md` with dated entries: monitoring outcome, feedback movements, fixes + verification. Append only, never rewrite history.
6. **Report** in TEAM STATUS format: overall health, per-section status, feedback queue, actions taken (verified), proposals awaiting approval, decisions needed from the user.

Approval boundaries always apply: no push/deploy/secrets/user-visible behavior changes without the user.
