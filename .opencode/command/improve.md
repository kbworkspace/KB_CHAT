---
description: Scan all sections for prioritized improvement opportunities (report first, implement after approval)
agent: team-lead
---

Run an improvement scan for KB-CHAT:

1. Ask each section specialist (`chats`, `status`, `calls`, `communities`, `channels`, `ai`, `settings`, `auth-security`, `android`, `qa-ci`, `devops`) — in parallel — for its top improvement candidates from its monitor routine: correctness risks first, then performance, then code health. Each candidate needs: evidence (file:line / failing check), effort (S/M/L), risk, and expected benefit.
2. Merge and de-duplicate across sections; cross-check against open feedback themes from the `feedback` agent (repeat symptoms rank higher).
3. Present ONE prioritized list (max ~10 items): severity/effort/risk, owning agent, verification plan. Mark the top 3 with a recommendation.
4. Implement nothing yet. Only after the user picks items, delegate them section by section with `qa-ci` verification at the end, and log outcomes in `.opencode/TEAM.md`.
