import { canonicalScopeId, parseScopeId, type ScopeId } from "../types.ts";

type ExternalRole = "member" | "owner" | "org_admin";

export interface ExternalMember {
  email: string;
  role: ExternalRole;
  expiresAt: number | null;
  kind?: "teammate" | "external";
  conversations?: string[];
  defaultBot?: boolean;
  inviteId?: string;
  invitedBy: string;
  createdAt: number;
  updatedAt: number;
}

export function externalMemberActive(m: ExternalMember, now = Date.now()): boolean {
  return (m.kind === "teammate" && m.expiresAt === null) || (typeof m.expiresAt === "number" && m.expiresAt > now);
}

export function validEmail(value: string): boolean {
  return value.length <= 254 && /^[^@\s,;<>"]+@[^@\s,;<>"]+\.[^@\s,;<>"]+$/.test(value);
}

export function normalizeExternalConversations(
  value: unknown,
): { ok: true; conversations: ScopeId[] } | { ok: false; message: string } {
  if (value === undefined) return { ok: true, conversations: [] };
  if (!Array.isArray(value) || value.length > 200)
    return { ok: false, message: "conversations must be an array of at most 200 shared scope ids" };
  const out = new Set<ScopeId>();
  for (const raw of value) {
    if (typeof raw !== "string" || !raw.trim())
      return { ok: false, message: "each conversation must be a shared scope id" };
    const scope = canonicalScopeId(raw.trim() as ScopeId);
    const { kind, ref } = parseScopeId(scope);
    if ((kind !== "channel" && kind !== "group") || !ref)
      return { ok: false, message: `conversation ${raw} must be a channel: or group: scope id` };
    out.add(scope);
  }
  return { ok: true, conversations: [...out].sort() };
}
