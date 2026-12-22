from typing import List, Dict, Any, Optional, AsyncGenerator
from app.ai.provider import get_ai_provider
from app.ai.agent.schemas import AgentMessage, AgentState, AgentResponse

# Provider-context bounds for agent turns, mirroring the /api/ai/chat
# history sanitize (app.api.ai HISTORY_LIMIT / HISTORY_CONTENT_MAX_CHARS)
# and the agent API's own load limit (app.api.agent HISTORY_LIMIT=20).
# Prior turns are replayed count-capped to the newest HISTORY_LIMIT, user/assistant only
# (stored system/tool turns must never reach the provider as instructions),
# each capped in chars; the just-appended current user turn is sent full.
# Enforced here in the core so the bound holds for any caller/state size,
# not only the API layer that happens to load at most 20 rows.
HISTORY_LIMIT = 20
HISTORY_CONTENT_MAX_CHARS = 4000
_HISTORY_ROLES = ("user", "assistant")


def _prepare_provider_messages(state: AgentState) -> List[Dict[str, Any]]:
    """Trim state to the bounded window and build the provider payload.

    Assumes state.messages[-1] is the just-appended current user turn
    (both run() and stream() append before calling). Side effect: the
    retained state is pruned to kept prior turns + current, so a
    long-lived state object cannot grow without bound either.
    """
    messages = state.messages
    if not messages:
        return []
    prior, current = messages[:-1], messages[-1]
    kept = [m for m in prior if m.role in _HISTORY_ROLES][-HISTORY_LIMIT:]
    messages[:] = kept + [current]
    payload = [
        {"role": m.role, "content": m.content[:HISTORY_CONTENT_MAX_CHARS]} for m in kept
    ]
    payload.append({"role": current.role, "content": current.content})
    return payload


class ServiceAgent:
    """Simple conversational service agent for Kronizen users."""

    def __init__(self, provider=None):
        # Optional per-request provider (model-picker selection); the
        # server default answers otherwise.
        self.provider = provider or get_ai_provider()

    async def run(self, user_message: str, state: AgentState = None) -> AgentResponse:
        if state is None:
            state = AgentState()

        state.messages.append(AgentMessage(role="user", content=user_message))

        try:
            response = await self.provider.chat(_prepare_provider_messages(state))
        except Exception as e:
            return AgentResponse(
                response=f"Sorry, I'm having trouble right now. Please try again! ({e})",
                actions_taken=[],
                files_changed=[],
            )

        state.messages.append(AgentMessage(role="assistant", content=response))
        return AgentResponse(response=response, actions_taken=[], files_changed=[])

    async def stream(
        self, user_message: str, state: AgentState = None
    ) -> AsyncGenerator[Dict[str, Any], None]:
        """Stream agent response token-by-token (Phase 20).

        Live providers yield real deltas; the help guide yields its full
        reply as one token. Events: `token` per delta, then `final`
        with the complete text. A provider error after partial output
        emits `error` carrying the partial text so the UI keeps what
        arrived instead of losing the turn.
        """
        if state is None:
            state = AgentState()

        state.messages.append(AgentMessage(role="user", content=user_message))
        payload = _prepare_provider_messages(state)

        full = ""
        try:
            async for delta in self.provider.chat_stream(payload):
                if not delta:
                    continue
                full += delta
                yield {"type": "token", "content": delta}
        except Exception as e:
            if full:
                state.messages.append(
                    AgentMessage(role="assistant", content=full)
                )
                yield {"type": "error", "content": full, "partial": True}
            else:
                yield {
                    "type": "error",
                    "content": "Sorry, I'm having trouble right now. Please try again!",
                }
            return

        state.messages.append(AgentMessage(role="assistant", content=full))
        yield {"type": "final", "content": full}


def get_agent(provider=None) -> ServiceAgent:
    return ServiceAgent(provider=provider)
