export interface User {
  id: number;
  username: string;
  display_name: string;
  email?: string;
  avatar_url?: string | null;
  about?: string | null;
  is_online?: boolean;
  last_seen?: string | null;
  created_at?: string | null;
  is_admin?: boolean;
}

export interface ConversationMember {
  id: number;
  user_id: number;
  username: string;
  display_name: string;
  avatar_url?: string | null;
  role: string;
  is_online?: boolean;
  last_seen?: string | null;
}

export interface LastMessage {
  id: number;
  content: string;
  sender_id?: number | null;
  sender_username?: string | null;
  created_at?: string | null;
  message_type: string;
}

export interface Conversation {
  id: number;
  is_group: boolean;
  title?: string | null;
  description?: string | null;
  avatar_url?: string | null;
  created_by?: number | null;
  created_at?: string | null;
  updated_at?: string | null;
  members: ConversationMember[];
  last_message?: LastMessage | null;
  unread_count: number;
  last_read_message_id?: number | null;
  is_muted?: boolean;
  is_pinned?: boolean;
  is_archived?: boolean;
  is_favorite?: boolean;
  muted_until?: string | null;
  only_admins_can_send?: boolean;
  disappearing_seconds?: number | null;
  slow_mode_seconds?: number | null;
  pet?: { name: string; xp: number; stage: string; emoji: string; next_stage_xp: number | null } | null;
}

export interface Attachment {
  id: number;
  filename: string;
  original_filename: string;
  file_path: string;
  file_size: number;
  mime_type: string;
  url?: string;
  cloudinary_url?: string | null;
}

export interface Reaction {
  id: number;
  user_id: number;
  username?: string | null;
  emoji: string;
}

export interface Message {
  id: number;
  conversation_id: number;
  sender_id?: number | null;
  sender_username?: string | null;
  sender_display_name?: string | null;
  sender_avatar?: string | null;
  content?: string | null;
  message_type: string;
  is_encrypted?: boolean;
  nonce?: string | null;
  view_once?: boolean;
  viewed_once?: boolean;
  is_passport?: boolean;
  passport_root_id?: number | null;
  voice_duration?: number | null;
  voice_cloudinary_url?: string | null;
  reply_to_id?: number | null;
  reply_to_content?: string | null;
  reply_to_sender?: string | null;
  reply_to_type?: string | null;
  is_deleted: boolean;
  is_edited: boolean;
  is_pinned?: boolean;
  pinned_at?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
  attachments: Attachment[];
  reactions: Reaction[];
  status?: string;
  /** Client-generated dedupe key: matches the optimistic row to the echo. */
  client_id?: string | null;
}

export interface ApiResponse<T> {
  success: boolean;
  data: T;
  message: string | null;
}

/** Phase 28: GET /api/users/{username} profile contract. Blocked either
 * way returns a minimal profile (common_* empty, no about/status). */
export interface UserProfile {
  id: number;
  username: string;
  display_name: string;
  avatar_url?: string | null;
  about?: string | null;
  is_online?: boolean;
  last_seen?: string | null;
  created_at?: string | null;
  is_self?: boolean;
  blocked_by_me?: boolean;
  has_blocked_me?: boolean;
  status_message?: string | null;
  active_status_count?: number;
  conversation_id?: number | null;
  common_groups?: { id: number; title: string; avatar_url?: string | null; member_count?: number }[];
  common_communities?: { id: number; name: string; avatar_url?: string | null }[];
  common_channels?: { id: number; name: string; avatar_url?: string | null }[];
}

/** Phase 28: GET /api/conversations/{id}/media-summary */
export interface MediaSummary {
  media: number;
  links: number;
  docs: number;
  voice: number;
  total_messages: number;
}
