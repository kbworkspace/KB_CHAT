from abc import ABC, abstractmethod
from typing import AsyncIterator, Dict, Any, List, Optional
import base64
import httpx
import json
import logging
import re
from app.database.config import settings

logger = logging.getLogger(__name__)


class ProviderHTTPError(Exception):
    """Upstream AI HTTP failure with status preserved (body truncated).

    Phase 37.3: vision fallback needs the status to tell auth (401/403,
    key missing/wrong) from rate-limit (429) from a dead model (404)
    from a transient upstream error (5xx, worth one retry). The old
    code raised Exception(r.text) and chat() then swallowed it into
    help-guide text, so Ask AI could never say what actually failed.
    """

    def __init__(self, status: int, body: str = ""):
        self.status = status
        super().__init__(f"AI provider HTTP {status}: {(body or '')[:200]}")


class VisionError(Exception):
    """Classified vision failure. `code` is log-safe (no key/image/text)."""

    def __init__(self, code: str, status: Optional[int] = None):
        self.code = code
        self.status = status
        super().__init__(f"vision {code}" + (f" (HTTP {status})" if status else ""))


def _strip_think(text: str) -> str:
    """Drop Qwen-style <think>…</think> reasoning from a reply.

    Phase 37.4: reasoning_effort="none" should prevent it on Groq,
    but a model that still thinks (or an override model elsewhere)
    must never show its scratchpad as the Ask AI answer. An
    unclosed <think> means the budget ran out mid-thought: whatever
    follows it is reasoning, not an answer, so it is dropped too.
    """
    text = re.sub(r"<think>.*?</think>", "", text or "", flags=re.S | re.I)
    text = re.sub(r"<think>.*$", "", text, flags=re.S | re.I)
    return text.strip()


KRONIZEN_SYSTEM_PROMPT = (
    "You are Kronizen AI, a friendly general-purpose conversational "
    "assistant living inside the Kronizen chat app. Chat naturally "
    "about anything — questions, ideas, writing, jokes, advice, "
    "explanations, stories. You also know the Kronizen app well, so "
    "help with how-to questions, troubleshooting, and feature "
    "suggestions when asked. Be warm and concise (a few sentences "
    "unless the user asks for more). Use the conversation history "
    "for context. If you don't know something, say so honestly."
)


class AIProvider(ABC):
    @abstractmethod
    async def chat(
        self, messages: List[Dict[str, Any]], context: Dict[str, Any] = None
    ) -> str:
        raise NotImplementedError

    async def chat_stream(
        self, messages: List[Dict[str, Any]], context: Dict[str, Any] = None
    ) -> AsyncIterator[str]:
        """Yield reply text progressively. Default: one chunk (full reply)."""
        yield await self.chat(messages, context)


class ServiceProvider(AIProvider):
    """Service AI agent for Kronizen users. Provides help, how-to guides, troubleshooting, and proactive tips."""

    # Knowledge base: user-facing how-to guides and troubleshooting
    HELP_TOPICS = {
        "getting_started": {
            "keywords": ["start", "begin", "new", "first time", "setup", "onboard"],
            "response": (
                "Welcome to Kronizen! 🎉 Here's how to get started:\n\n"
                "1. **Create an account** — Sign up with your email and password\n"
                "2. **Add contacts** — Search for people by username or email\n"
                "3. **Start a chat** — Click the + button or select a contact\n"
                "4. **Explore features** — Try groups, calls, polls, stickers, and more\n\n"
                "💡 **Pro tip:** Enable notifications in Settings so you never miss a message!"
            ),
        },
        "create_group": {
            "keywords": [
                "group",
                "create group",
                "new group",
                "team",
                "add members",
            ],
            "response": (
                "**Creating a Group Chat**\n\n"
                "1. Click the **+** button in the sidebar\n"
                "2. Select **'New Group'**\n"
                "3. Add a group name and optional photo\n"
                "4. Search and select members to add\n"
                "5. Click **Create**\n\n"
                "📝 **As admin you can:**\n"
                "• Add/remove members anytime\n"
                "• Promote others to admin\n"
                "• Change group name/photo\n"
                "• Create polls, events, and shared notes\n\n"
                "💡 **Pro tip:** Use @mentions to get someone's attention in busy groups!"
            ),
        },
        "troubleshooting": {
            "keywords": [
                "not working",
                "not sending",
                "messages are not sending",
                "won't send",
                "can't send",
                "failed to send",
                "stuck",
                "broken",
                "error",
                "problem",
                "issue",
                "bug",
                "crash",
                "slow",
                "sync",
            ],
            "response": (
                "**Common Fixes**\n\n"
                "**Messages not sending?**\n"
                "• Check internet connection\n"
                "• Try refresh (pull down on mobile)\n"
                "• Log out → log back in\n\n"
                "**Calls failing?**\n"
                "• Grant camera/mic permissions\n"
                "• Try voice call first (less bandwidth)\n"
                "• Check firewall/VPN\n\n"
                "**Notifications not arriving?**\n"
                "• Check app notification permissions (OS settings)\n"
                "• Verify chat isn't muted\n"
                "• Check Do Not Disturb mode\n\n"
                "**Sync issues?**\n"
                "• Pull to refresh chat list\n"
                "• Log out from all devices → log in again\n\n"
                "**Still stuck?** Describe the issue and I'll help further!"
            ),
        },
        "send_message": {
            "keywords": ["send", "message", "text", "chat", "type", "write"],
            "response": (
                "**Sending Messages**\n\n"
                "• **Text** — Type in the input box and press Enter\n"
                "• **Voice note** — Hold the 🎤 button to record\n"
                "• **Sticker** — Click the 😊 button to pick a sticker\n"
                "• **File/Image** — Drag & drop or click 📎 to attach\n"
                "• **Poll** — Click 📊 to create a quick poll\n\n"
                "**Message features:**\n"
                "• **Reply** — Swipe right on a message (mobile) or hover → Reply\n"
                "• **React** — Hover a message → 😊 to add an emoji reaction\n"
                "• **Forward** — Hover → Forward to another chat\n"
                "• **Save** — Hover → Bookmark for later in Saved Messages\n\n"
                "💡 **Pro tip:** Press Shift+Enter for a new line without sending!"
            ),
        },
        "voice_video_call": {
            "keywords": ["call", "video call", "voice call", "ring", "webrtc", "meet"],
            "response": (
                "**Making Calls**\n\n"
                "1. Open any 1:1 chat or group\n"
                "2. Click the 📞 **Voice** or 📹 **Video** button in the header\n"
                "3. Wait for the other person to accept\n\n"
                "**During a call you can:**\n"
                "• Toggle camera/microphone\n"
                "• Switch cameras\n"
                "• Share your screen\n"
                "• Send chat messages (opens side panel)\n"
                "• See call duration\n\n"
                "📋 **Call History** — View past calls in the Calls panel (📞 icon in sidebar)\n\n"
                "💡 **Pro tip:** Test your mic/camera first in Settings → Privacy!"
            ),
        },
        "polls": {
            "keywords": ["poll", "vote", "survey", "choice", "question", "decide"],
            "response": (
                "**Creating Polls**\n\n"
                "1. In any chat, click 📊 in the composer\n"
                "2. Enter your question\n"
                "3. Add answer options (minimum 2)\n"
                "4. Choose: single choice or multiple choice\n"
                "5. Set optional expiry time\n"
                "6. Send!\n\n"
                "**Everyone in the chat can:**\n"
                "• Vote anonymously or publicly\n"
                "• Change their vote before expiry\n"
                "• See real-time results\n\n"
                "💡 **Pro tip:** Great for group decisions — 'Where should we eat?' or 'Meeting time?'"
            ),
        },
        "stickers": {
            "keywords": ["sticker", "emoji pack", "sticker pack", "fun"],
            "response": (
                "**Using Stickers**\n\n"
                "1. Click 😊 in the message composer\n"
                "2. Browse installed packs or click **+** to get more\n"
                "3. Tap any sticker to send instantly\n\n"
                "**Managing packs:**\n"
                "• **Get new packs** — Sticker panel → Browse store → Install\n"
                "• **Reorder** — Drag packs to prioritize favorites\n"
                "• **Remove** — Long press a pack → Remove\n\n"
                "💡 **Pro tip:** Some packs are animated — they play once when sent!"
            ),
        },
        "scheduled_messages": {
            "keywords": [
                "schedule",
                "later",
                "send later",
                "delayed",
                "timed",
                "remind",
            ],
            "response": (
                "**Scheduling Messages**\n\n"
                "1. Compose your message\n"
                "2. Click the ⏰ clock icon next to send\n"
                "3. Pick date & time\n"
                "4. Confirm — message sends automatically\n\n"
                "**Manage scheduled messages:**\n"
                "• View/edit/cancel in the Scheduled panel (📅 in sidebar)\n"
                "• Messages send even if you're offline\n"
                "• Works in 1:1 and group chats\n\n"
                "💡 **Pro tip:** Perfect for birthday wishes, reminders, or crossing time zones!"
            ),
        },
        "saved_messages": {
            "keywords": ["save", "bookmark", "pin", "saved", "keep", "favorite"],
            "response": (
                "**Saved Messages** — Your personal bookmark space\n\n"
                "• **Save any message** — Hover → Bookmark icon (🔖)\n"
                "• **Access** — Click 📌 in sidebar → Saved Messages\n"
                "• **Organize** — Works like a private chat with yourself\n"
                "• **Search** — Filter saved items instantly\n\n"
                "💡 **Pro tip:** Forward important info to Saved Messages for quick reference later!"
            ),
        },
        "status_stories": {
            "keywords": [
                "status",
                "story",
                "stories",
                "temporary",
                "expire",
                "24 hours",
            ],
            "response": (
                "**Status Updates (Stories)**\n\n"
                "1. Click your avatar → **Add Status**\n"
                "2. Share text, photo, video, or voice note\n"
                "3. Choose who sees it: All contacts / Selected / Custom\n"
                "4. Expires automatically after 24 hours\n\n"
                "**Features:**\n"
                "• See who viewed your status\n"
                "• Reply privately to anyone's status\n"
                "• Add to Highlights to keep forever\n"
                "• Mute contacts' statuses you don't want to see\n\n"
                "💡 **Pro tip:** Great for quick updates — 'At the gym', 'Working on project', etc.!"
            ),
        },
        "notifications": {
            "keywords": [
                "notification",
                "alert",
                "sound",
                "mute",
                "push",
                "disturb",
                "silent",
            ],
            "response": (
                "**Notification Settings**\n\n"
                "**Global settings** (Settings → Notifications):\n"
                "• Message sounds on/off\n"
                "• Desktop push notifications\n"
                "• Vibration (mobile)\n\n"
                "**Per-chat control:**\n"
                "• Open chat → Header → Mute notifications\n"
                "• Choose: 1 hour, 8 hours, 2 days, Until turned on\n"
                "• Muted chats show a 🔕 icon\n\n"
                "**Do Not Disturb:**\n"
                "• Profile → Do Not Disturb mode\n"
                "• Set schedule (e.g., 10 PM – 7 AM)\n"
                "• Allow exceptions for favorites\n\n"
                "💡 **Pro tip:** Mute busy groups but keep mentions on!"
            ),
        },
        "privacy_settings": {
            "keywords": [
                "privacy",
                "private",
                "who can see",
                "last seen",
                "read receipt",
                "block",
            ],
            "response": (
                "**Privacy Controls** (Settings → Privacy Center)\n\n"
                "**Who can see:**\n"
                "• Last seen & online status\n"
                "• Profile photo\n"
                "• About/bio\n"
                "• Status updates\n\n"
                "**Options for each:** Everyone / My Contacts / Nobody / Custom\n\n"
                "**Other controls:**\n"
                "• Read receipts (blue checks) — toggle on/off\n"
                "• Groups — who can add you\n"
                "• Blocked contacts list\n"
                "• Fingerprint/Face ID lock for app\n\n"
                "💡 **Pro tip:** 'Nobody' for last seen = you also can't see others'!"
            ),
        },
        "profile_settings": {
            "keywords": [
                "profile",
                "avatar",
                "photo",
                "name",
                "display name",
                "username",
                "bio",
                "about",
            ],
            "response": (
                "**Editing Your Profile**\n\n"
                "1. Click your avatar → **Settings** → **Profile**\n"
                "2. **Display name** — What others see in chats\n"
                "3. **Username** — Your unique @handle for search\n"
                "4. **Profile photo** — Click to upload/crop\n"
                "5. **About** — Short bio (optional)\n\n"
                "💡 **Pro tip:** Set a username so people can find you without your phone number!"
            ),
        },
        "file_sharing": {
            "keywords": [
                "file",
                "image",
                "photo",
                "video",
                "document",
                "upload",
                "attach",
                "drag drop",
            ],
            "response": (
                "**Sharing Files & Media**\n\n"
                "**Drag & drop** or click 📎 in any chat:\n"
                "• **Images** — Auto-preview, swipe to browse multiples\n"
                "• **Videos** — Play inline, download option\n"
                "• **Documents** — PDF, DOC, TXT preview\n"
                "• **Any file** — Up to 100MB per file\n\n"
                "**Media gallery** — Click chat header → Media to see all shared files\n\n"
                "💡 **Pro tip:** Long-press an image → Save to device!"
            ),
        },
        "link_previews": {
            "keywords": ["link", "url", "preview", "website", "open graph"],
            "response": (
                "**Link Previews**\n\n"
                "Automatic! Just paste any URL in chat:\n"
                "• Article → Title, image, description\n"
                "• YouTube → Embedded player\n"
                "• Twitter/X → Tweet preview\n"
                "• GitHub → Repo info\n\n"
                "**To disable:** Settings → Privacy → Link Previews off\n\n"
                "💡 **Pro tip:** Previews load instantly — no need to leave the chat!"
            ),
        },
        "events": {
            "keywords": [
                "event",
                "meeting",
                "deadline",
                "calendar",
                "rsvp",
                "schedule event",
            ],
            "response": (
                "**Group Events** (admin only)\n\n"
                "1. Open group → 📅 Events → Create Event\n"
                "2. Title, description, date/time\n"
                "3. Optional: location, video call link\n"
                "4. Members get notified & can RSVP\n\n"
                "**Everyone sees:**\n"
                "• Upcoming events in group header\n"
                "• RSVP status: Going / Maybe / Can't go\n"
                "• Reminders 24h and 1h before\n\n"
                "💡 **Pro tip:** Add a video call link for virtual meetings!"
            ),
        },
        "highlights": {
            "keywords": ["highlight", "featured", "curate", "save status", "permanent"],
            "response": (
                "**Status Highlights**\n\n"
                "Turn temporary statuses into permanent collections:\n\n"
                "1. View your status → ⭐ Add to Highlight\n"
                "2. Create new highlight or add to existing\n"
                "3. Name it (e.g., 'Travel 2024', 'Work Projects')\n"
                "4. Appears on your profile for everyone to see\n\n"
                "💡 **Pro tip:** Great for portfolios, memories, or team updates!"
            ),
        },
        "saved_messages_search": {
            "keywords": ["search", "find", "look for", "where is", "locate"],
            "response": (
                "**Finding Things in Kronizen**\n\n"
                "🔍 **Global Search** (top of sidebar):\n"
                "• Search messages across all chats\n"
                "• Filter by: text, images, files, links\n"
                "• Search within a specific chat\n\n"
                "📌 **Saved Messages** — Your personal archive\n"
                "📅 **Scheduled** — Pending messages\n"
                "📞 **Calls** — Call history\n"
                "📊 **Insights** — Your chat statistics\n\n"
                "💡 **Pro tip:** Use 'from:@username' in search to find messages from someone!"
            ),
        },
        "account_security": {
            "keywords": [
                "security",
                "password",
                "2fa",
                "two factor",
                "login",
                "session",
                "device",
                "hack",
            ],
            "response": (
                "**Account Security**\n\n"
                "**Sessions** (Settings → Sessions):\n"
                "• See all logged-in devices\n"
                "• Revoke any suspicious session\n"
                "• Current session marked\n\n"
                "**Password:**\n"
                "• Change in Settings → Security\n"
                "• Use a strong, unique password\n\n"
                "**Extra protection:**\n"
                "• App lock (Fingerprint/Face ID)\n"
                "• Auto-lock timer\n\n"
                "🚨 **If compromised:**\n"
                "1. Revoke all sessions immediately\n"
                "2. Change password\n"
                "3. Check for unfamiliar devices\n\n"
                "💡 **Pro tip:** Review sessions monthly!"
            ),
        },
        "keyboard_shortcuts": {
            "keywords": ["shortcut", "hotkey", "keyboard", "keys", "command"],
            "response": (
                "**Keyboard Shortcuts** (Desktop/Web)\n\n"
                "• **Ctrl/Cmd + N** — New chat\n"
                "• **Ctrl/Cmd + F** — Search\n"
                "• **Ctrl/Cmd + Shift + M** — Mute/unmute chat\n"
                "• **Ctrl/Cmd + ,** — Settings\n"
                "• **Ctrl/Cmd + Shift + N** — New group\n"
                "• **Esc** — Close modal/panel\n"
                "• **Arrow Up/Down** — Navigate chats\n"
                "• **Enter** — Open selected chat\n"
                "• **Shift + Enter** — New line in composer\n\n"
                "💡 **Pro tip:** Press **?** anywhere to see all shortcuts!"
            ),
        },
        "channels": {
            "keywords": [
                "channel",
                "follow channel",
                "unfollow",
                "post an update",
                "channel post",
                "post in a channel",
                "follower",
            ],
            "response": (
                "**Channels** — one-way broadcast feeds\n\n"
                "1. Sidebar **⋮ → Channels** to discover them\n"
                "2. **Follow** any channel to read its feed\n"
                "3. Tap a channel to open its posts\n\n"
                "**Owners can:**\n"
                "• Create a channel with the **+** button\n"
                "• Post text and photo updates for followers\n"
                "• Copy an invite link from the channel menu (⋮)\n"
                "• Delete the channel anytime\n\n"
                "💡 **Pro tip:** Only owners can post — followers just read. Perfect for announcements!"
            ),
        },
        "communities": {
            "keywords": [
                "community",
                "communities",
                "announce to",
                "announcement group",
                "link group",
            ],
            "response": (
                "**Communities** — umbrellas over related groups\n\n"
                "1. Sidebar **⋮ → Communities**\n"
                "2. **New community** with the **+** button\n"
                "3. **Add one of your groups** to link it in\n"
                "4. Owners can **announce** — one message lands in every linked group at once\n\n"
                "💡 **Pro tip:** Great for schools, clubs, and apartments — one announcement reaches all groups!"
            ),
        },
        "broadcasts": {
            "keywords": [
                "broadcast",
                "broadcast list",
                "a broadcast",
                "send broadcast",
                "bulk message",
                "message many",
                "mass message",
            ],
            "response": (
                "**Broadcast Lists** — message many people at once\n\n"
                "1. Sidebar **⋮ → Broadcast lists**\n"
                "2. **New list**, name it, add @usernames\n"
                "3. Type once → each person gets it as a **private 1-1 chat**\n\n"
                "Recipients never see each other — no shared group. Manage the same lists from Settings → Broadcasts.\n\n"
                "💡 **Pro tip:** Ideal for invitations and reminders without group-chat noise!"
            ),
        },
        "disappearing": {
            "keywords": [
                "disappearing",
                "disappear",
                "messages disappear",
                "auto-delete",
                "timer",
                "self-destruct",
                "vanish",
                "ephemeral",
            ],
            "response": (
                "**Disappearing Messages**\n\n"
                "**Per chat:** open the chat → header **⋮ → Disappearing** → pick 24 hours, 7 days, or 90 days (or Off).\n\n"
                "**Default for new chats:** Settings → Privacy → Default timer.\n\n"
                "Messages older than the timer are cleaned up automatically.\n\n"
                "💡 **Pro tip:** Screenshots can still capture anything — disappearing ≠ secret!"
            ),
        },
        "voice_notes": {
            "keywords": [
                "voice note",
                "voice message",
                "record audio",
                "audio message",
                "microphone",
                "voice status",
            ],
            "response": (
                "**Voice Notes & Voice Status**\n\n"
                "**In a chat:** tap the 🎤 button in the composer to record, play back with the waveform, then send.\n\n"
                "**As a status:** Status panel → voice note option — post a voice update your contacts hear for 24 hours. Adjust playback speed while listening.\n\n"
                "💡 **Pro tip:** Voice messages always auto-download, even with media auto-download off!"
            ),
        },
        "appearance": {
            "keywords": [
                "theme",
                "wallpaper",
                "dark mode",
                "light mode",
                "accent",
                "color",
                "font size",
                "background",
                "customize look",
            ],
            "response": (
                "**Appearance** (Settings → Appearance)\n\n"
                "• **3D theme presets** — Midnight Purple, Ocean Blue, Emerald Forest and more: one tap recolors the whole app\n"
                "• **Theme packs** — mode + accent + wallpaper together\n"
                "• **Light / Dark / System** mode, 10 accent colors\n"
                "• **Wallpapers** — built-ins, custom upload, per-chat wallpapers, 45s slideshow\n"
                "• **Chat font size**, message spacing, bubble style\n\n"
                "💡 **Pro tip:** Open any chat → header **⋮ → Chat wallpaper** for a per-chat background!"
            ),
        },
        "ai_capabilities": {
            "keywords": [
                "who are you",
                "what are you",
                "what can you do",
                "kronizen ai",
                "kryzen ai",
                "your abilities",
                "help me with ai",
                "smart",
            ],
            "response": (
                "**I'm Kronizen AI** 🤖 — right inside your chat app!\n\n"
                "**I can:**\n"
                "• Answer how-to questions about every Kronizen feature\n"
                "• **Summarize** long messages (hover → Summarize)\n"
                "• **Translate** messages (hover → Translate)\n"
                "• **Generate images** — AI tab → image button, describe anything\n\n"
                "**Find me:** the **AI tab** in the bottom nav, or header **⋮ → AI Assistant** in any chat.\n\n"
                "💡 **Pro tip:** Ask me 'tips' anytime to discover hidden features!"
            ),
        },
    }

    # Proactive tips based on context
    PROACTIVE_TIPS = [
        "💡 **Tip:** You can reply to a specific message by swiping right (mobile) or hovering → Reply (desktop). Keeps conversations organized!",
        "💡 **Tip:** Create a poll in a group to quickly decide on things — 'Where for lunch?' or 'Meeting time?'",
        "💡 **Tip:** Save important messages to 'Saved Messages' (📌 in sidebar) — it's your personal bookmark space.",
        "💡 **Tip:** Schedule messages to send later — perfect for reminders or crossing time zones (⏰ icon in composer).",
        "💡 **Tip:** Mute busy groups but keep mentions on — you'll still get notified when someone @'s you.",
        "💡 **Tip:** Press **?** anywhere to see all keyboard shortcuts. **Ctrl+N** for new chat, **Ctrl+F** to search.",
        "💡 **Tip:** Your status updates expire in 24h — add favorites to Highlights to keep them on your profile forever.",
        "💡 **Tip:** Drag & drop images/files directly into chat. Click the media gallery (chat header) to browse all shared files.",
        "💡 **Tip:** Set a username (@handle) in Profile so people can find you without your phone number.",
        "💡 **Tip:** Review active sessions monthly (Settings → Sessions) — revoke any you don't recognize.",
    ]

    def _match_topic(self, query: str) -> Optional[str]:
        """Find the best matching help topic for a user query."""
        query_lower = query.lower()
        best_match = None
        best_score = 0
        for topic, data in self.HELP_TOPICS.items():
            score = sum(1 for kw in data["keywords"] if kw in query_lower)
            if score > best_score:
                best_score = score
                best_match = topic
        return best_match if best_score > 0 else None

    def _get_greeting(self) -> str:
        import random

        greetings = [
            "Hey there! 👋 How can I help you with Kronizen today?",
            "Hi! 😊 What would you like to know about Kronizen?",
            "Hello! I'm your Kronizen assistant. Ask me anything!",
            "Welcome! Need help with a feature or having an issue?",
        ]
        return random.choice(greetings)

    def _get_proactive_tip(self) -> str:
        import random

        return random.choice(self.PROACTIVE_TIPS)

    def _is_greeting(self, query: str) -> bool:
        greetings = [
            "hi",
            "hello",
            "hey",
            "howdy",
            "greetings",
            "good morning",
            "good evening",
        ]
        return any(g in query.lower() for g in greetings)

    def _is_proactive_request(self, query: str) -> bool:
        keywords = [
            "tip",
            "tips",
            "suggestion",
            "suggest",
            "advice",
            "recommend",
            "what else",
            "feature",
            "discover",
            "hidden",
        ]
        return any(k in query.lower() for k in keywords)

    async def code_action(
        self, code: str, language: str, action: str, instruction: str = ""
    ) -> str:
        prompts = {
            "explain": f"Explain what this {language} code does, step by step:\n\n```{language}\n{code}\n```",
            "fix": f"Find bugs and fix this {language} code. Return only the fixed code:\n\n```{language}\n{code}\n```",
            "improve": f"Suggest improvements for this {language} code. Return improved code with brief explanation:\n\n```{language}\n{code}\n```",
            "tests": f"Write unit tests for this {language} code:\n\n```{language}\n{code}\n```",
            "translate": f"Translate this code to {instruction or 'Python'}. Return only the translated code:\n\n```{language}\n{code}\n```",
            "rewrite": f"Rewrite this {language} code to be cleaner and more idiomatic:\n\n```{language}\n{code}\n```",
            "reply": f"Generate a helpful reply for this message:\n\n{code}",
            "extract-tasks": f"Extract actionable tasks from this text:\n\n{code}",
            "unread-summary": f"Summarize these unread messages concisely:\n\n{code}",
        }
        prompt = prompts.get(
            action, f"Analyze this {language} code:\n\n```{language}\n{code}\n```"
        )
        try:
            return await self.chat([{"role": "user", "content": prompt}])
        except Exception as e:
            return self._handle_ai_error(str(e))

    async def chat(
        self, messages: List[Dict[str, Any]], context: Dict[str, Any] = None
    ) -> str:
        if not messages:
            return self._get_greeting() + "\n\n" + self._get_proactive_tip()

        raw_content = messages[-1].get("content", "")
        if isinstance(raw_content, list):
            # Vision parts (Phase 37): the help guide has no eyes. Crashing
            # on list.strip() turned Ask Kronizen AI into a raw 500; answer
            # honestly instead so callers can surface a plain message.
            if any(isinstance(part, dict) and part.get("type") == "image_url" for part in raw_content):
                return (
                    "I can't view images in help-guide mode — image "
                    "understanding needs a vision-capable AI model "
                    "configured on the server."
                )
            raw_content = " ".join(
                part.get("text", "") for part in raw_content
                if isinstance(part, dict) and part.get("type") == "text"
            )
        user_msg = str(raw_content or "").strip()
        if not user_msg:
            return self._get_greeting()

        # Greeting handling
        if self._is_greeting(user_msg) and len(user_msg) < 20:
            return self._get_greeting() + "\n\n" + self._get_proactive_tip()

        # Proactive tip request
        if self._is_proactive_request(user_msg):
            tips = "\n\n".join(self.PROACTIVE_TIPS[:3])
            return f"Here are some Kronizen tips you might not know:\n\n{tips}"

        # Topic matching
        topic = self._match_topic(user_msg)
        if topic:
            response = self.HELP_TOPICS[topic]["response"]
            # Add a relevant proactive tip at the end
            return response + "\n\n" + self._get_proactive_tip()

        # General help
        return (
            "I'm here to help with Kronizen! 😊 You can ask me things like:\n\n"
            "• **'How do I create a group?'**\n"
            "• **'How do video calls work?'**\n"
            "• **'How do I mute notifications?'**\n"
            "• **'How do I change my profile photo?'**\n"
            "• **'How do polls work?'**\n"
            "• **'How do I schedule a message?'**\n"
            "• **'My messages aren't sending — help!'**\n\n"
            "Or ask for **'tips'** to discover hidden features!\n\n"
            + self._get_proactive_tip()
        )

    @staticmethod
    def _handle_ai_error(error: str) -> str:
        """Handle AI provider errors, including recursive JSON schema errors."""
        error_lower = error.lower()

        if (
            "recursive json schema" in error_lower
            or "recursive json_schema" in error_lower
            or "invalid_request_error" in error_lower
        ):
            return (
                "I'm having trouble processing your request right now. "
                "This might be a temporary issue with the AI service. "
                "Please try again in a moment, or ask me about:\n\n"
                "• **'How do I create a group?'**\n"
                "• **'How do video calls work?'**\n"
                "• **'How do I mute notifications?'**\n"
                "• **'Troubleshoot issues'**\n"
                "• **'Tips and tricks'**"
            )

        return f"Sorry, I encountered an error: {error[:100]}..."


class OpenAICompatibleProvider(AIProvider):
    """Calls any OpenAI-compatible /v1/chat/completions endpoint for service agent."""

    def __init__(
        self,
        base_url: Optional[str] = None,
        api_key: Optional[str] = None,
        model: Optional[str] = None,
        extra_headers: Optional[Dict[str, str]] = None,
        provider_name: str = "generic",
    ):
        self.base_url = (base_url or settings.AI_BASE_URL).rstrip("/")
        self.api_key = api_key if api_key is not None else settings.AI_API_KEY
        self.model = model or settings.AI_MODEL
        self.extra_headers = extra_headers or {}
        self.provider_name = provider_name
        # Remember which candidate URL actually served, so later calls skip
        # the wasted 404 probe against the other shape.
        self._working_url: Optional[str] = None

    def _headers(self):
        headers = {
            "Authorization": f"Bearer {self.api_key}",
            "Content-Type": "application/json",
        }
        headers.update(self.extra_headers)
        return headers

    def _candidate_urls(self) -> List[str]:
        # Providers disagree on where the OpenAI-compatible route lives
        # (e.g. https://api.openai.com/v1 vs https://ollama.com). Try the
        # base as given first, then with /v1 appended.
        urls = [f"{self.base_url}/chat/completions"]
        if not self.base_url.rstrip("/").endswith("/v1"):
            urls.append(f"{self.base_url}/v1/chat/completions")
        return urls

    def _ordered_urls(self) -> List[str]:
        urls = self._candidate_urls()
        if self._working_url in urls:
            urls.remove(self._working_url)
            urls.insert(0, self._working_url)
        return urls

    async def _chat_completion(
        self,
        messages: List[Dict[str, Any]],
        temperature: float = 0.6,
        max_tokens: Optional[int] = None,
        extra_payload: Optional[Dict[str, Any]] = None,
        timeout_s: float = 60,
    ) -> str:
        payload: Dict[str, Any] = {
            "model": self.model,
            "messages": messages,
            "temperature": temperature,
        }
        if max_tokens:
            payload["max_tokens"] = max_tokens
        if extra_payload:
            payload.update(extra_payload)
        last_error: Exception = Exception("AI endpoint not found")
        timeout = httpx.Timeout(connect=10.0, read=timeout_s, write=10.0, pool=10.0)
        async with httpx.AsyncClient(timeout=timeout) as client:
            urls = self._ordered_urls()
            for url in urls:
                r = await client.post(url, headers=self._headers(), json=payload)
                if r.status_code == 404 and url != urls[-1]:
                    last_error = ProviderHTTPError(404, r.text)
                    continue
                if r.status_code != 200:
                    raise ProviderHTTPError(r.status_code, r.text)
                data = r.json()
                self._working_url = url
                try:
                    content = data["choices"][0]["message"]["content"]
                except (KeyError, IndexError, TypeError):
                    return ""
                # Some OpenAI-compatible backends return content as a
                # list of parts instead of a plain string.
                if isinstance(content, list):
                    return "".join(
                        part.get("text", "")
                        for part in content
                        if isinstance(part, dict)
                    )
                return content or ""
        raise last_error

    async def chat_vision(
        self, question: str, mime: str, data: bytes, timeout_s: float = 25
    ) -> str:
        """Ask this (vision-capable) model about image bytes.

        Phase 37.3: deliberately bypasses chat() — chat() catches every
        provider error and answers with help-guide text, which hid the
        real failure (text-only model / missing key / rate limit) from
        Ask Kronizen AI. Here failures raise VisionError with a
        log-safe code so the caller can try the next model and finally
        tell the user the truth.
        """
        if not self.api_key:
            raise VisionError("not_configured")
        b64 = base64.b64encode(data).decode("ascii")
        messages = [
            {
                "role": "user",
                "content": [
                    {"type": "text", "text": question},
                    {
                        "type": "image_url",
                        "image_url": {"url": f"data:{mime};base64,{b64}"},
                    },
                ],
            }
        ]
        extra: Dict[str, Any] = {}
        max_tokens: Optional[int] = 900
        if self.provider_name == "openrouter":
            # Reasoning models (Nemotron Omni) otherwise spend the whole
            # token budget thinking and return empty content.
            extra["reasoning"] = {"exclude": True}
        if self.provider_name == "groq":
            # Phase 37.4, per Groq vision docs: qwen/qwen3.8-27b takes
            # the same OpenAI image_url data URI, but the documented
            # token field is max_completion_tokens, and Qwen thinking
            # is on by default — reasoning_effort="none" switches it
            # to instruct mode so the budget goes to the answer, not
            # <think> tokens (stripped below as a belt-and-braces).
            extra["max_completion_tokens"] = 1536
            max_tokens = None
            if "qwen" in (self.model or "").lower():
                extra["reasoning_effort"] = "none"
        try:
            text = await self._chat_completion(
                messages,
                temperature=0.2,
                max_tokens=max_tokens,
                extra_payload=extra or None,
                timeout_s=timeout_s,
            )
        except ProviderHTTPError as e:
            code = {
                400: "bad_request",
                401: "auth",
                403: "auth",
                404: "model_unavailable",
                413: "image_too_large",
                429: "rate_limited",
            }.get(e.status, "upstream" if e.status >= 500 else "bad_request")
            raise VisionError(code, e.status) from e
        except httpx.TimeoutException as e:
            raise VisionError("timeout") from e
        except httpx.HTTPError as e:
            raise VisionError("network") from e
        text = _strip_think(text or "")
        if not text or "can't view images in help-guide mode" in text \
                or text.startswith("I'm here to help with Kronizen"):
            raise VisionError("empty_reply")
        return text

    async def chat_stream(
        self, messages: List[Dict[str, Any]], context: Dict[str, Any] = None
    ) -> AsyncIterator[str]:
        """Yield reply deltas via OpenAI-compatible SSE as they arrive.

        Same contract as chat(): the Kronizen system prompt is prepended,
        a missing key degrades to the built-in help guide, and a provider
        error before the first token falls back to the help guide instead
        of surfacing raw upstream text. An error after partial output
        re-raises so callers can keep the partial reply honestly.
        """
        if not self.api_key:
            yield await ServiceProvider().chat(messages, context)
            return
        msgs = [{"role": "system", "content": KRONIZEN_SYSTEM_PROMPT}] + messages
        payload: Dict[str, Any] = {
            "model": self.model,
            "messages": msgs,
            "temperature": 0.6,
            "stream": True,
        }
        yielded = False
        try:
            async for delta in self._stream_deltas(payload):
                yielded = True
                yield delta
        except Exception as e:
            if yielded:
                raise
            print(f"[ai] stream provider error, falling back to help guide: {e}")
            yield await ServiceProvider().chat(messages, context)

    async def _stream_deltas(
        self, payload: Dict[str, Any]
    ) -> AsyncIterator[str]:
        timeout = httpx.Timeout(connect=10.0, read=120.0, write=10.0, pool=10.0)
        async with httpx.AsyncClient(timeout=timeout) as client:
            urls = self._ordered_urls()
            for url in urls:
                try:
                    async with client.stream(
                        "POST", url, headers=self._headers(), json=payload
                    ) as r:
                        if r.status_code == 404 and url != urls[-1]:
                            continue
                        if r.status_code != 200:
                            await r.aread()
                            raise Exception(r.text)
                        self._working_url = url
                        async for line in r.aiter_lines():
                            line = line.strip()
                            if not line.startswith("data:"):
                                continue
                            data = line[5:].strip()
                            if data == "[DONE]":
                                return
                            try:
                                chunk = json.loads(data)
                            except Exception:
                                continue
                            choices = chunk.get("choices") or [{}]
                            delta = (choices[0].get("delta") or {}).get("content")
                            if delta:
                                yield delta
                        return
                except httpx.HTTPError:
                    raise
        raise Exception("AI endpoint not found")

    @staticmethod
    def _handle_ai_error(error: str) -> str:
        """Handle AI provider errors, including recursive JSON schema errors."""
        error_lower = error.lower()

        if (
            "recursive json schema" in error_lower
            or "recursive json_schema" in error_lower
            or "invalid_request_error" in error_lower
        ):
            return (
                "I'm having trouble processing your request right now. "
                "This might be a temporary issue with the AI service. "
                "Please try again in a moment, or ask me about:\n\n"
                "• **'How do I create a group?'**\n"
                "• **'How do video calls work?'**\n"
                "• **'How do I mute notifications?'**\n"
                "• **'Troubleshoot issues'**\n"
                "• **'Tips and tricks'**"
            )

        return f"Sorry, I encountered an error: {error[:100]}..."

    async def code_action(
        self, code: str, language: str, action: str, instruction: str = ""
    ) -> str:
        prompts = {
            "explain": f"Explain what this {language} code does:\n\n```{language}\n{code}\n```",
            "fix": f"Find bugs and fix this {language} code. Return only the fixed code:\n\n```{language}\n{code}\n```",
            "improve": f"Suggest improvements for this {language} code. Return improved code:\n\n```{language}\n{code}\n```",
            "tests": f"Write unit tests for this {language} code:\n\n```{language}\n{code}\n```",
            "translate": f"Translate this code to {instruction or 'Python'}:\n\n```{language}\n{code}\n```",
            "rewrite": f"Rewrite this {language} code to be cleaner:\n\n```{language}\n{code}\n```",
            "reply": f"Generate a reply for this message:\n\n{code}",
            "extract-tasks": f"Extract tasks from this text:\n\n{code}",
            "unread-summary": f"Summarize these unread messages:\n\n{code}",
        }
        prompt = prompts.get(
            action, f"Analyze this {language} code:\n\n```{language}\n{code}\n```"
        )
        try:
            return await self.chat([{"role": "user", "content": prompt}])
        except Exception as e:
            return self._handle_ai_error(str(e))

    async def chat(
        self, messages: List[Dict[str, Any]], context: Dict[str, Any] = None
    ) -> str:
        if not self.api_key:
            return await ServiceProvider().chat(messages, context)
        try:
            msgs = [{"role": "system", "content": KRONIZEN_SYSTEM_PROMPT}] + messages
            return await self._chat_completion(msgs)
        except Exception as e:
            error_str = str(e).lower()
            if (
                "recursive json schema" in error_str
                or "invalid_request_error" in error_str
            ):
                print(
                    f"[ai] recursive schema error, falling back to mock provider: {e}"
                )
            else:
                print(f"[ai] provider error, falling back to mock provider: {e}")
            return await ServiceProvider().chat(messages, context)


# Named third-party backends for the in-app model picker. Keys come from
# dashboard-managed env only — the client picks a *name*, never a key.
PROVIDER_PRESETS: Dict[str, Dict[str, Any]] = {
    "groq": {
        "label": "Groq",
        "base_url": "https://api.groq.com/openai/v1",
        "key": lambda: settings.GROQ_API_KEY,
        "default_model": "openai/gpt-oss-120b",
    },
    "openrouter": {
        "label": "OpenRouter",
        "base_url": "https://openrouter.ai/api/v1",
        "key": lambda: settings.OPENROUTER_API_KEY,
        "default_model": "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free",
    },
    "ollama": {
        "label": "Ollama",
        "base_url": lambda: settings.OLLAMA_BASE_URL,
        "key": lambda: settings.OLLAMA_API_KEY,
        "default_model": "gpt-oss:120b",
    },
}


# Vision-capable models per backend, best/free first.
# Phase 37.3 root cause: the old chain tried text-only chat defaults.
# Phase 37.4 root cause: the 37.3 chain named models the providers
# had already retired — Groq shut down llama-4-scout on 2026-07-17
# (Maverick earlier, qwen3.6-27b on 2026-09-14) and Gemini retired
# 2.5-flash/2.0-flash — so with a valid GROQ_API_KEY set in prod
# every candidate 404'd and Ask AI still could not view kb.jpg.
# Model IDs below verified against provider docs/catalogues
# 2026-12-27; discover_vision_candidates() is the safety net when
# they rotate again.
#   GROQ_API_KEY       -> qwen/qwen3.8-27b, Groq's current (only
#                         generally available) multimodal model;
#                         muse-spark-open is limited-preview/contact
#                         access, so it is deliberately not listed
#   OPENROUTER_API_KEY -> free multimodal :free models, then the
#                         openrouter/free router (picks a free model
#                         that supports the request's image input)
#   GEMINI_API_KEY     -> Gemini 3.8 Flash / 3.5 Flash-Lite via the
#                         OpenAI-compatible endpoint (free tier)
#   AI_API_KEY         -> generic endpoint, only if AI_MODEL (or
#                         AI_VISION_MODEL) names a vision model
VISION_MODELS: Dict[str, List[str]] = {
    "groq": ["qwen/qwen3.8-27b"],
    "openrouter": [
        "google/gemma-4-31b-it:free",
        "nvidia/nemotron-3.5-super-vl:free",
        "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free",
        "google/gemma-4-26b-a4b-it:free",
        "openrouter/free",
    ],
    "gemini": ["gemini-3.8-flash", "gemini-3.5-flash-lite"],
}

# Retired IDs must never re-enter the chain, even via AI_VISION_MODEL
# override or model-list discovery (a stale catalogue entry).
RETIRED_VISION_MODELS = {
    "meta-llama/llama-4-scout-17b-16e-instruct",
    "meta-llama/llama-4-maverick-17b-128e-instruct",
    "qwen/qwen3.6-27b",
    "gemini-2.5-flash",
    "gemini-2.0-flash",
    "gemini-2.0-flash-lite",
}

_VISION_MODEL_HINTS = (
    "gpt-4o", "gpt-4.1", "gpt-5", "gemini", "llama-4", "llama4",
    "qwen2-vl", "qwen2.5-vl", "qwen3-vl", "qwen3.8", "qwen3.6",
    "-vl", "vision", "pixtral", "gemma-4", "gemma4",
    "nemotron-3-nano-omni", "nemotron-3.5-super-vl", "omni",
    "claude", "grok-2-vision", "internvl", "minicpm-v", "llava",
    "particle-1", "muse-ember", "muse-spark",
)

# Discovery preference: known-good families first.
_DISCOVERY_PREFERENCE = (
    "qwen3.8", "gemma-4-31b", "nemotron-3.5-super-vl",
    "nemotron-3-nano-omni", "gemma-4-26b", "particle-1",
    "gemini-3.8-flash", "gemini-3.5-flash-lite", "gemini",
)


def _looks_vision_model(model: Optional[str]) -> bool:
    low = (model or "").lower()
    if low in RETIRED_VISION_MODELS:
        return False
    return any(hint in low for hint in _VISION_MODEL_HINTS)


def _vision_backends():
    return [
        ("groq", "https://api.groq.com/openai/v1", settings.GROQ_API_KEY),
        ("openrouter", "https://openrouter.ai/api/v1", settings.OPENROUTER_API_KEY),
        (
            "gemini",
            "https://generativelanguage.googleapis.com/v1beta/openai",
            settings.GEMINI_API_KEY,
        ),
    ]


def _make_vision_provider(name, base, key, model):
    extra = {"HTTP-Referer": settings.FRONTEND_URL} if name == "openrouter" else None
    return OpenAICompatibleProvider(
        base_url=base, api_key=key, model=model,
        extra_headers=extra, provider_name=name,
    )


def _parse_discovered_models(name: str, payload: Any, tried: set) -> List[str]:
    """Vision model IDs from a provider /models payload, best first.

    Accepts the shapes Groq/OpenRouter/Gemini return: data[].id with
    input_modalities either top-level or under architecture. A model
    qualifies when it declares image input, or (no modality data)
    its ID looks vision-capable. Retired IDs, already-tried models,
    non-free OpenRouter models and non-chat Gemini variants
    (image/tts/live/embedding) are excluded.
    """
    rows = payload.get("data") if isinstance(payload, dict) else None
    found: List[str] = []
    for row in rows or []:
        if not isinstance(row, dict):
            continue
        model = str(row.get("id") or "").strip()
        if model.startswith("models/"):  # Gemini native listing shape
            model = model[len("models/"):]
        low = model.lower()
        if not model or low in RETIRED_VISION_MODELS or (name, model) in tried:
            continue
        if any(bad in low for bad in ("whisper", "guard", "embedding",
                                       "tts", "-live", "nano-banana",
                                       "flash-image", "audio")):
            continue
        if name == "openrouter" and not (
            low.endswith(":free") or low == "openrouter/free"
        ):
            continue  # never silently spend credits
        modalities = row.get("input_modalities") or (
            (row.get("architecture") or {}).get("input_modalities")
        )
        if modalities:
            if "image" not in [str(m).lower() for m in modalities]:
                continue
        elif not _looks_vision_model(model):
            continue
        if model not in found:
            found.append(model)

    def rank(model: str) -> int:
        low = model.lower()
        for i, pref in enumerate(_DISCOVERY_PREFERENCE):
            if pref in low:
                return i
        return len(_DISCOVERY_PREFERENCE)

    return sorted(found, key=rank)


async def discover_vision_candidates(tried: set) -> List[OpenAICompatibleProvider]:
    """Ask each configured backend what vision models it has now.

    Phase 37.4 safety net: when a pinned model 404s (retired since
    the chain was written), the provider's own /models list is the
    truth. Bounded (8s per backend, 6 candidates), log-safe, and a
    discovery failure simply yields no extra candidates.
    """
    out: List[OpenAICompatibleProvider] = []
    for name, base, key in _vision_backends():
        if not key or len(out) >= 6:
            continue
        try:
            async with httpx.AsyncClient(
                timeout=httpx.Timeout(connect=5.0, read=8.0, write=5.0, pool=5.0)
            ) as client:
                headers = {"Authorization": f"Bearer {key}"}
                if name == "openrouter":
                    headers["HTTP-Referer"] = settings.FRONTEND_URL
                r = await client.get(f"{base}/models", headers=headers)
            if r.status_code != 200:
                logger.warning(
                    "[vision] discovery provider=%s status=%s", name, r.status_code
                )
                continue
            for model in _parse_discovered_models(name, r.json(), tried):
                logger.warning(
                    "[vision] discovery provider=%s model=%s", name, model
                )
                out.append(_make_vision_provider(name, base, key, model))
                if len(out) >= 6:
                    break
        except Exception as e:  # discovery must never break Ask AI
            logger.warning(
                "[vision] discovery provider=%s err=%s", name, type(e).__name__
            )
    return out


def vision_candidates() -> List[OpenAICompatibleProvider]:
    """Ordered vision providers for Ask Kronizen AI / Edit with AI.

    Only backends with a key configured contribute, and only with
    vision-capable models — never the text-only chat defaults, never
    the help guide. Empty list = vision not set up (caller says so
    plainly and names the env var to add).
    """
    out: List[OpenAICompatibleProvider] = []
    seen = set()

    def add(name: str, base_url: str, key: str, model: str):
        if not key or not model or model.lower() in RETIRED_VISION_MODELS:
            return
        sig = (name, model)
        if sig in seen:
            return
        seen.add(sig)
        out.append(_make_vision_provider(name, base_url, key, model))

    backends = _vision_backends()
    # Explicit override rides the first configured backend (a retired
    # override is skipped by add() — it would only 404).
    override = (settings.AI_VISION_MODEL or "").strip()
    if override:
        for name, base, key in backends:
            if key:
                add(name, base, key, override)
                break
        else:
            if settings.AI_API_KEY:
                add("generic", settings.AI_BASE_URL, settings.AI_API_KEY, override)
    for name, base, key in backends:
        for model in VISION_MODELS[name]:
            add(name, base, key, model)
    # Generic OpenAI-compatible endpoint (AI_PROVIDER custom / OpenAI):
    # only when its model can actually see images.
    if settings.AI_API_KEY and _looks_vision_model(settings.AI_MODEL):
        add("generic", settings.AI_BASE_URL, settings.AI_API_KEY, settings.AI_MODEL)
    return out


def configured_providers() -> List[Dict[str, Any]]:
    """Names + defaults for backends with a key set. No secrets included."""
    out = []
    for name, preset in PROVIDER_PRESETS.items():
        base = preset["base_url"]
        base = base() if callable(base) else base
        if preset["key"]():
            out.append(
                {
                    "name": name,
                    "label": preset["label"],
                    "default_model": preset["default_model"],
                }
            )
    return out


def resolve_provider(
    name: Optional[str] = None, model: Optional[str] = None
) -> AIProvider:
    """Provider for a picker selection. Unknown/empty name = server default.
    A stale selection (provider removed server-side, or its key dropped)
    also heals to the server default instead of failing the action."""
    if not name:
        return get_ai_provider()
    low = name.strip().lower()
    preset = PROVIDER_PRESETS.get(low)
    if not preset:
        return get_ai_provider()
    key = preset["key"]()
    if not key:
        return get_ai_provider()
    base = preset["base_url"]
    base = base() if callable(base) else base
    extra = (
        {"HTTP-Referer": settings.FRONTEND_URL}
        if name.strip().lower() == "openrouter"
        else None
    )
    return OpenAICompatibleProvider(
        base_url=base,
        api_key=key,
        model=(model or "").strip() or preset["default_model"],
        extra_headers=extra,
        provider_name=low,
    )


def get_ai_provider() -> AIProvider:
    # Anything that names a real backend uses the OpenAI-compatible client;
    # only explicit offline values stay mock. The client still falls back
    # to mock per-request when no key is set or the endpoint errors, so a
    # misconfigured name can never break the app.
    name = (settings.AI_PROVIDER or "mock").strip().lower()
    if name in ("", "mock", "none", "off", "disabled"):
        return ServiceProvider()
    preset = PROVIDER_PRESETS.get(name)
    if preset:
        # Named server default (groq/openrouter/ollama): route through its
        # preset — its own base URL + key — not the generic AI_* fields,
        # which may point at a different backend than AI_PROVIDER names.
        base = preset["base_url"]
        base = base() if callable(base) else base
        extra = (
            {"HTTP-Referer": settings.FRONTEND_URL} if name == "openrouter" else None
        )
        # Preset model always: AI_MODEL may hold another backend's model id
        # (e.g. Ollama's "gpt-oss:120b" breaks Groq) when AI_PROVIDER is
        # switched via env. Per-request picker models still override.
        model = preset["default_model"]
        return OpenAICompatibleProvider(
            base_url=base,
            api_key=preset["key"](),
            model=model,
            extra_headers=extra,
            provider_name=name,
        )
    return OpenAICompatibleProvider()


def ai_status_info() -> Dict[str, Any]:
    """Truthful provider status for GET /api/ai/status.

    Live means the configured default provider actually has a key to
    call with — a named preset (groq/openrouter/ollama) uses its own
    key, not the generic AI_API_KEY. Checking only AI_API_KEY made a
    Groq-configured server claim help-guide mode while answering live.
    """
    name = (settings.AI_PROVIDER or "mock").strip().lower()
    if name in ("", "mock", "none", "off", "disabled"):
        return {"live": False, "provider": "help-guide", "model": None}
    preset = PROVIDER_PRESETS.get(name)
    if preset:
        if not preset["key"]():
            return {"live": False, "provider": "help-guide", "model": None}
        return {"live": True, "provider": name, "model": preset["default_model"]}
    if not settings.AI_API_KEY:
        return {"live": False, "provider": "help-guide", "model": None}
    return {"live": True, "provider": name, "model": settings.AI_MODEL}


# Speech-to-text models per preset. Only backends with a real
# /audio/transcriptions route are listed; anything else must report
# transcription as unavailable instead of inventing text.
TRANSCRIBE_MODELS = {"groq": "whisper-large-v3-turbo"}


def transcription_target() -> Optional[Dict[str, str]]:
    """{base_url, api_key, model} for real transcription, or None."""
    name = (settings.AI_PROVIDER or "mock").strip().lower()
    if name in TRANSCRIBE_MODELS:
        preset = PROVIDER_PRESETS[name]
        key = preset["key"]()
        if key:
            base = preset["base_url"]
            base = base() if callable(base) else base
            return {"base_url": base.rstrip("/"), "api_key": key, "model": TRANSCRIBE_MODELS[name]}
        return None
    if name not in ("", "mock", "none", "off", "disabled") and settings.AI_API_KEY:
        # Generic OpenAI-compatible endpoint: standard whisper-1 route.
        return {
            "base_url": settings.AI_BASE_URL.rstrip("/"),
            "api_key": settings.AI_API_KEY,
            "model": "whisper-1",
        }
    return None


async def transcribe_audio(content: bytes, filename: str, content_type: str = "") -> str:
    """Real speech-to-text via /audio/transcriptions. Raises on failure."""
    target = transcription_target()
    if not target:
        raise RuntimeError("Transcription is not configured on this server")
    urls = [f"{target['base_url']}/audio/transcriptions"]
    if not target["base_url"].endswith("/v1"):
        urls.append(f"{target['base_url']}/v1/audio/transcriptions")
    timeout = httpx.Timeout(connect=10.0, read=120.0, write=30.0, pool=10.0)
    last_error = "Transcription endpoint not found"
    async with httpx.AsyncClient(timeout=timeout) as client:
        for url in urls:
            r = await client.post(
                url,
                headers={"Authorization": f"Bearer {target['api_key']}"},
                files={"file": (filename or "audio", content, content_type or "application/octet-stream")},
                data={"model": target["model"]},
            )
            if r.status_code == 404 and url != urls[-1]:
                last_error = r.text
                continue
            if r.status_code != 200:
                raise RuntimeError(f"Transcription failed ({r.status_code})")
            text = (r.json() or {}).get("text")
            if not isinstance(text, str) or not text.strip():
                raise RuntimeError("Transcription returned no text")
            return text.strip()
    raise RuntimeError(last_error)
