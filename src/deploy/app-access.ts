import {
  generalAccessOf,
  type GeneralAccess,
  orgAccessNote,
  orgDisplayName,
  PUBLIC_ACCESS_NOTE,
} from "../../plugins/chassis/src/app-access.ts";
import { parseScopeId, type ScopeKind } from "../types.ts";

type AppAudienceLevel = "private" | "workspace" | "shared" | "org" | "public";

export type AppAudience = {
  level: AppAudienceLevel;
  label: string;
  count?: number;
};

export type AppAccess = {
  level: GeneralAccess;
  label: string;
  detail: string;
  canEdit: boolean;
  audience: AppAudience;
};

const NOUNS: Record<ScopeKind, [one: string, many: string]> = {
  personal: ["person", "people"],
  channel: ["channel", "channels"],
  group: ["group chat", "group chats"],
  team: ["team", "teams"],
  org: ["organization", "organizations"],
  persona: ["persona", "personas"],
};

export function appAudience(opts: {
  ownerScopeId: string;
  public: boolean;
  grantees: ReadonlyArray<{ scope: string }>;
}): AppAudience {
  if (opts.public) return { level: "public", label: "Public" };
  const ownerKind = parseScopeId(opts.ownerScopeId).kind;
  const grantKinds = opts.grantees
    .map((g) => parseScopeId(g.scope).kind)
    .filter((kind): kind is ScopeKind => kind !== null);
  if (ownerKind === "org" || grantKinds.includes("org")) return { level: "org", label: "Org" };
  const people = grantKinds.filter((kind) => kind === "personal").length;
  if (people > 0) {
    return { level: "shared", label: `Shared with ${people} ${people === 1 ? "person" : "people"}`, count: people };
  }
  if ((ownerKind && ownerKind !== "personal") || grantKinds.some((kind) => kind !== "personal")) {
    return { level: "workspace", label: "Workspace" };
  }
  return { level: "private", label: "Private" };
}

export function appAccess(opts: {
  ownerScopeId: string;
  public: boolean;
  grantees: ReadonlyArray<{ scope: string }>;
  canEdit: boolean;
  orgName?: string | undefined;
}): AppAccess {
  const { canEdit } = opts;
  const audience = appAudience(opts);
  const general = generalAccessOf({ ...opts, owners: [opts.ownerScopeId] });
  if (general === "public") return { level: "public", label: "Public", detail: PUBLIC_ACCESS_NOTE, canEdit, audience };
  if (general === "org") {
    return {
      level: "org",
      label: orgDisplayName(opts.orgName),
      detail: orgAccessNote(opts.orgName),
      canEdit,
      audience,
    };
  }
  const owner = parseScopeId(opts.ownerScopeId).kind === "personal" ? [] : [opts.ownerScopeId];
  const kinds = [...new Set([...owner, ...opts.grantees.map((g) => g.scope)])].flatMap(
    (scope) => parseScopeId(scope).kind ?? [],
  );
  if (!kinds.length)
    return {
      level: general,
      label: "Restricted",
      detail: canEdit ? "Only you can open" : "Only the owner can open",
      canEdit,
      audience,
    };
  const counts = new Map<ScopeKind, number>();
  for (const kind of kinds) counts.set(kind, (counts.get(kind) ?? 0) + 1);
  const words = [...counts].map(([kind, n]) => `${n} ${NOUNS[kind][n === 1 ? 0 : 1]}`);
  const [only] = counts;
  let label = only && counts.size === 1 ? words[0]! : "Shared";
  if (only && counts.size === 1 && only[1] === 1 && only[0] !== "personal") {
    const noun = NOUNS[only[0]][0];
    label = noun[0]!.toUpperCase() + noun.slice(1);
  }
  return {
    level: general,
    label,
    detail: `Shared with ${new Intl.ListFormat("en", { type: "conjunction" }).format(words)}`,
    canEdit,
    audience,
  };
}
