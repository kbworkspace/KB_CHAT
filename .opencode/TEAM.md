# KB-CHAT Agent Team Charter

Multi-agent maintenance setup for this repo, implemented as OpenCode project agents
(`.opencode/agent/*.md`, auto-discovered) and slash commands (`.opencode/command/*.md`).
Defined independently of the OpenCode version: files use only the common
`description`/`mode` frontmatter, so they load on both the 1.x CLI and V2.

## Hierarchy

```
user ──► team-lead (primary, orchestrates) ──► section specialists (subagents)
                                              └─► feedback (intake/triage/tracking)
```

The lead delegates, verifies, and reports. Specialists monitor, improve, and fix
inside their scope. Nobody crosses an approval boundary (push, deploy, secrets,
auth behavior changes, user-visible changes) without the user.

## Roster

Product-section agents (each owns its feature's frontend + backend slice):

| Agent | Mode | Owns | Monitor routine (summary) |
|---|---|---|---|
| `team-lead` (Arjun) | primary/all | Delegation, verification, ledger, reporting | Runs cycles via commands below |
| `chats` (Meera) | subagent | ChatPage/ChatView/messages/groups/polls/media + conversations/messages/groups APIs, websocket flow | websocket/groups/perf tests, receipts/offline/pagination smells |
| `status` (Kavin) | subagent | StatusPanel/StatusViewer + `status.py` | Status tests (coverage gap flagged), server-side expiry/privacy |
| `calls` (Divya) | subagent | CallModal/GroupCallModal/groupCall store + `calls`, `group_calls`, signaling | Call tests (gap flagged), ICE/TURN fallback, track cleanup |
| `communities` (Priya) | subagent | CommunitiesPanel + `communities.py` | Announcements tests, server-side admin/member permissions |
| `channels` (Rahul) | subagent | Channels/Broadcast panels + `channels`, `broadcasts` | Channel/broadcast tests, fan-out integrity, send permissions |
| `ai` (Nila) | subagent | KBAIPage/AgentPanel/AiMarkdown + agent/AI backend, providers, vector index | Agent tests, provider health (no keys printed), timeout/context/XSS smells |
| `settings` (Karthik) | subagent | SettingsPage/Panel/settings subcomponents, profile/privacy/theme/lock + settings APIs | Settings tests, preference-apply/privacy-enforcement smells |

Cross-cutting support agents:

| Agent | Mode | Owns | Monitor routine (summary) |
|---|---|---|---|
| `auth-security` (Vijay) | subagent | Auth/session/refresh/passkeys/moderation, secrets handling | Session test suites, cookie/CORS/token audit — highest caution |
| `android` (Anitha) | subagent | Capacitor shell, Firebase/push, APK releases | cap sync drift, JDK 21 release build, version sync |
| `qa-ci` (Saravanan) | subagent | `tests/`, e2e, `.github/workflows/ci.yml` | Full suites with honest counts, flake hunts, verifies others' fixes |
| `devops` (Manoj) | subagent | Docker, Render config, env surface, Sentry/health | Config drift (names only), Docker parse, health/Sentry presence |
| `feedback` (Geetha) | subagent | In-app feedback + GitHub issues intake | Dedupe → classify (section, S1–S4) → route → track to VERIFIED |

Built-in `explore` (read-only search) is available to all.

## Commands (run any time in OpenCode)

| Command | What it does |
|---|---|
| `/monitor` | All sections run monitor checklists in parallel; lead summarizes health |
| `/feedback-review` | Triage feedback queue, route S1/S2 fixes, verify, close loop |
| `/improve` | Prioritized improvement proposals per section (report first) |
| `/maintain` | Full cycle: monitor → feedback → improve → assign → verify → ledger |

To use a specialist directly, mention it (e.g. "ask the android agent to build a release APK")
or let `team-lead` delegate. Switch the primary agent to `team-lead` with Tab/agent selection
if you want the lead persona by default — `build` remains available.

## Feedback loop

1. **Intake** (`feedback` agent): in-app feedback (`POST /api/feedback`, admin read endpoints → `/admin` Feedback tab) + GitHub issues.
2. **Triage**: category (bug/idea/other), owning section, severity S1 (core/session broken) → S4 (idea/polish).
3. **Route**: precise assignment to the section specialist via `team-lead`.
4. **Verify**: `qa-ci` evidence before FIXED is accepted.
5. **Close**: ledger state → VERIFIED → CLOSED; user-facing closure only with approval.

## Approval boundaries (all agents)

- No `git push`, deploys, dashboard/DNS changes, data deletion without user approval.
- No printing/committing secrets, tokens, keys, or `.env` values — shapes and lengths only.
- Auth/session behavior, cookie attributes, and lifetimes: `auth-security` proposes, user approves, then implement.
- Unverified work is reported as unverified. Failures are reported, never hidden or skipped-to-green.

## Environment facts worth knowing

- Android release builds need **JDK 21** (`D:\Java\jdk-21.0.12.1+1`); default Java 26 fails in `compileReleaseJavaWithJavac`. Set `JAVA_HOME` accordingly, then `npm run build`, `npx cap sync android`, `gradlew assembleRelease`.
- Backend tests: `python -m pytest tests/ -q` from repo root. Frontend: `npm run build` + `npx vitest run` from `frontend/`.
- Access tokens are short-lived (15 min); web sessions ride the HttpOnly `kb_refresh` cookie, native sessions the OD-4 body refresh token persisted by the app shell.

## Maintenance ledger

Append-only. One entry per team task or feedback movement. Format:
`YYYY-MM-DD | section | finding/fix | action + agent | verification`

### Feedback items

Format: `YYYY-MM-DD | #id | category | section | severity | state | notes`

### Entries

- 2026-12-13 | android+auth-security | Native app logged out on every close (refresh token never reached the shell; access JWT is 15-min, memory-only) | Backend returns body refresh token to native callers + rotation successor (`session_auth.py`); frontend persists it (`session.ts`, `api.ts`); web stays cookie-only | `tests/test_native_refresh.py` + session suites (30 passed), frontend tests (15 passed), release APK built and verified to contain the fix
- 2026-12-15 | team-lead | Agent team setup requested (monitor/improve/feedback per section) | Created `.opencode/agent/*` (lead + 8 specialists), `.opencode/command/*` (monitor, feedback-review, improve, maintain), this charter | Files load on OpenCode 1.x and V2 (common frontmatter only); verified with `opencode agent list` (all 9 agents present); pending first `/monitor` run by user
- 2026-12-15 | team-lead | Roster restructured to product sections per user direction (Chats/Status/Calls/Communities/Channels/AI/Settings), superseding generic backend/frontend/ai-agent split | Replaced `backend`/`frontend`/`ai-agent` with 7 full-stack section agents (`chats`, `status`, `calls`, `communities`, `channels`, `ai`, `settings`); kept support agents (`auth-security`, `android`, `qa-ci`, `devops`, `feedback`); updated `team-lead` roster, feedback routing, commands, and this charter | Verified with fresh-DB `opencode agent list` (all 13 agents present, obsolete 3 absent)
- 2026-12-15 | ai+frontend | Team chat page at `/team` requested: all agents on one page, each under its own name | Created `frontend/src/pages/TeamPage.tsx` + named roster `frontend/src/components/team/agents.ts` (Arjun/team-lead, Meera/chats, Kavin/status, Divya/calls, Priya/communities, Rahul/channels, Nila/ai, Karthik/settings, Vijay/auth-security, Anitha/android, Saravanan/qa-ci, Manoj/devops, Geetha/feedback); chat via existing `/api/ai/chat` with per-agent persona; mobile Team tab + desktop sidebar menu entry; history persisted per agent | Roster tests 3 passed; session/auth tests still green (18 total); `npm run build` OK (TeamPage chunk emitted); `cap sync android` done — APK rebuild still pending
- 2026-12-16 | team-lead | User direction: agents must NOT live inside the app — keep them separate (OpenCode/dev side only) | Removed the `/team` page, Team bottom-tab, and sidebar menu entry from the app (frontend diffs fully reverted to HEAD); dev agents in `.opencode/agent/*` + commands + this charter remain untouched; kept the unrelated backend dead-provider fallback in `ai.py` (+ test) since it fixes `/ai` chat generally | No `TeamPage`/`onTeam` references left in `frontend/src` (grep clean); `npm run build` OK after removal
- 2026-12-16 | team-lead | Improvement cycle round 1: all 7 section agents in parallel, one verified improvement each (user-requested 24h improvement loop) | chats: saved-messages SQL bound + batched IN-loads replacing N+1 (`saved.py`), default limit 200/max 500; status: `allowed_user_ids` audience leak gated to owner (`status.py`) + new `tests/test_status_privacy.py`; calls: `end_call` idempotent terminal-state guard, first outcome wins (`calls.py`) + regression test in `test_api.py`; communities: announcements limit applied after dedupe, bounded fetch (`communities.py`); channels: broadcast create enforces 50-member cap (`broadcasts.py`); ai: client chat history sanitized to user/assistant turns, 4000-char/entry + 10-turn caps (`ai.py`, alongside earlier provider-error fallback); settings: enum allowlist validation for theme/visibility fields, invalid PATCH applies nothing (`settings.py`) | Each section's targeted tests passed with failing-first regression tests (chats 20, status 7 + test_api 52, calls 5, communities 3+4, channels 14, ai 5 backend + 7 frontend, settings 2+6); lead spot-verified combined diff (12 files +439/−53, both `test_api.py` tests intact). Follow-ups queued: group_calls end idempotency note, conversations-list pagination decision, `extended.py` PATCH /privacy + `backup.py` restore validation, status `view_count` gating + `media_type` whitelist + viewers dedupe/batch, AiMarkdown external-image policy, saved-messages default 200 vs 500 decision
- 2026-12-16 | team-lead | Improvement cycle round 2 (round-1 follow-ups); 6 of 7 agents hit OpenCode free-usage limit mid-task after landing edits but before reporting | calls: group-call end idempotency — repeat end returns 200 already-ended, no extra note/fan-out (`group_calls.py`); chats: conversations list optional SQL `limit` param, default shape unchanged (`conversations.py`); status: `view_count` owner-only + `media_type` whitelist on with-media create (`status.py`); communities: description ≤500 server bound + non-string payloads 400 (`communities.py`); ai: external markdown images blocked by default with load-on-demand chip (`AiMarkdown.tsx`) — lead fixed data-URL stripping via custom `aiUrlTransform` after verifying 1 failing test; settings: PATCH /privacy enum validation (`extended.py`) + backup-restore enum validation (`backup.py`); channels: NO round-2 change landed (quota cut before work) — retry pending quota | Lead re-verified everything in-process: backend suites 22 passed + test_api subset 10 passed, AiMarkdown 11 passed after fix, frontend build OK. Rahul (channels) round-2 monitor/improve still pending — retry when provider quota available (switch model or Go subscription)
- 2026-12-16 | team-lead | Improvement cycle round 3 (research best improvement per section, implement until done); 6 PM daily automation created (aut_2848030310012PzWkEc1pcP2Wg, cron 0 18 * * * Asia/Kolkata) + midnight commit automation (aut_284848239001Ra34DqI2PP8g4j, cron 0 0 * * * Asia/Kolkata, verify-then-commit agent files only, no push) | chats: sidebar DOM windowing PAGE_SIZE=50 + Show-more, full-list fetch semantics preserved, network pagination deferred as proposal (`ConversationList.tsx` + new paging tests); status: viewers endpoint batched profile lookups + anti-probing DB tests (`status.py`, `test_status_privacy.py`) — lead also fixed stale `test_perf_batching.py` view_count assertion (owner-only since round 2); calls: missed/reject after accept coerces to ended (`calls.py`); communities: list limit applied after visibility filter, HIGH bug (`communities.py`); channels: broadcasts list optional SQL limit, default unchanged (`broadcasts.py`) — round-2 quota retry succeeded; ai: agent-core provider context bounds 20 turns/4000 chars both paths (`ai/agent/core.py`); settings: avatar explicit-null clear + 500-char cap (`users.py`, `schemas/user.py`) | All sections verified: chats 5 new + 49 frontend + 17 backend + build OK, status 9 + lead-fixed perf test pass, calls 7, communities 6+7, channels 15, ai 6, settings 4+4. Midnight job commits verified diff (no push) from 2026-12-18 00:00 IST
