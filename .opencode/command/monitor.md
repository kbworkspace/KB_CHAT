---
description: Run every section's monitor checklist in parallel and summarize team health
agent: team-lead
---

Run the full team monitoring cycle for KB-CHAT:

1. Launch the section specialists in parallel (`chats`, `status`, `calls`, `communities`, `channels`, `ai`, `settings`, `auth-security`, `android`, `qa-ci`, `devops`), each running its own monitor routine from its agent definition. Scope to recent changes first (`git status`/`git log`), broaden only if something looks off.
2. Include the `feedback` agent for a queue snapshot (open count by severity, oldest item).
3. Collect all section reports. Verify any claimed failure/fix yourself where cheap; mark unverified claims as such.
4. Present the TEAM STATUS report (format in the team-lead agent definition): overall GREEN/YELLOW/RED, per-section status, top findings by severity with file:line, feedback queue state, and decisions needed from the user.
5. Do not fix anything in monitor mode unless a finding is trivial, safe, and in-scope — list fixes as proposals otherwise. Record monitoring outcomes in `.opencode/TEAM.md` ledger.
