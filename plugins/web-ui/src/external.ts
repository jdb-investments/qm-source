import { html, render } from "lit";
import "./external.css";
import { api, ApiError, withBase } from "./core-fetch";
import type { Me } from "./shell-state";

interface ExternalContext {
  scopeId: string;
  kind: "personal" | "channel" | "group";
  name: string | null;
  sessionCount?: number;
  lastActivityAt?: number | null;
}

interface ExternalSession {
  id: string;
  threadRef: string;
  scopeId: string;
  title?: string;
  personaId?: string;
  type?: string;
  working?: boolean;
}

interface ExternalItem {
  seq: number;
  kind: string;
  author?: string | null;
  text?: string | null;
  variant?: string | null;
  hidden?: boolean | null;
  body?: Record<string, unknown>;
}

interface SessionDetail {
  session: ExternalSession;
  items: ExternalItem[];
  earlierItems?: number;
}

interface ExternalMe extends Me {
  external?: boolean;
  botName?: string;
  allowedBots?: Array<{ id: string | null; name: string }>;
}

const state = {
  me: null as ExternalMe | null,
  contexts: [] as ExternalContext[],
  scope: null as string | null,
  sessions: [] as ExternalSession[],
  session: null as ExternalSession | null,
  items: [] as ExternalItem[],
  draft: "",
  busy: false,
  loadingSessions: false,
  loadingSession: false,
  sending: false,
  polling: false,
  error: "",
  bot: "default",
  newSession: false,
};

const botOptions = (): Array<{ id: string | null; name: string }> => state.me?.allowedBots ?? [];
const botValue = (id: string | null): string => (id === null ? "default" : id);
const selectedBotId = (): string | null => (state.bot === "default" ? null : state.bot);
const botAllowed = (id: string | null): boolean => botOptions().some((bot) => bot.id === id);
const defaultBot = (): string => (botOptions()[0] ? botValue(botOptions()[0]!.id) : "default");
const root = () => document.getElementById("app") as HTMLElement | null;
const q = <T extends HTMLElement>(id: string): T | null => document.getElementById(id) as T | null;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function resetSelection() {
  state.session = null;
  state.items = [];
  state.sessions = [];
  state.newSession = false;
  state.error = "";
}

function setError(error: unknown, fallback: string) {
  if (error instanceof ApiError) state.error = error.message;
  else if (error instanceof Error) state.error = error.message;
  else state.error = fallback;
  drawStatus();
}

function itemText(item: ExternalItem): { role: "user" | "assistant"; name?: string; text: string } | null {
  if (item.hidden === true || item.variant) return null;
  if (item.kind !== "UserMessage" && item.kind !== "SteeringMessage" && item.kind !== "AgentMessage") return null;
  const bodyText = typeof item.body?.text === "string" ? item.body.text : "";
  const text = item.text ?? bodyText;
  if (!text || !text.trim()) return null;
  if (item.kind === "AgentMessage") return { role: "assistant", text };
  const author = typeof item.author === "string" ? item.author : undefined;
  const name = author && author !== state.me?.user ? author : undefined;
  return { role: "user", ...(name ? { name } : {}), text };
}

function drawContexts() {
  const host = q("ext-contexts");
  if (!host) return;
  if (!state.contexts.length) {
    render(html`<div class="ext-empty">No shared conversations have been enabled for your account yet.</div>`, host);
    return;
  }
  render(
    html`<div class="ext-list">
      ${state.contexts.map(
        (context) =>
          html`<button
            type="button"
            class="ext-item ${context.scopeId === state.scope ? "active" : ""}"
            @click=${() => void selectContext(context.scopeId)}
          >
            <span>${context.name?.trim() || context.scopeId}</span>
            <small>${context.kind === "channel" ? "Channel" : "Group"}</small>
          </button>`,
      )}
    </div>`,
    host,
  );
}

function drawSessions() {
  const host = q("ext-sessions");
  if (!host) return;
  if (!state.scope) {
    render(html`<div class="ext-empty">Select a shared conversation.</div>`, host);
    return;
  }
  if (state.loadingSessions) {
    render(html`<div class="ext-empty">Loading…</div>`, host);
    return;
  }
  if (!state.sessions.length) {
    render(html`<div class="ext-empty">No conversations here yet. Start one below.</div>`, host);
    return;
  }
  render(
    html`<div class="ext-list">
      ${state.sessions.map(
        (session) =>
          html`<button
            type="button"
            class="ext-item ${state.session?.id === session.id && !state.newSession ? "active" : ""}"
            @click=${() => void openSession(session.id)}
          >
            <span>${session.title?.trim() || "Untitled conversation"}</span>
          </button>`,
      )}
    </div>`,
    host,
  );
}

function drawChatHead() {
  const host = q("ext-chat-head");
  if (!host) return;
  const context = state.contexts.find((item) => item.scopeId === state.scope);
  const bots = botOptions();
  const title = state.newSession ? "New conversation" : state.session?.title?.trim() || "Select a conversation";
  render(
    html`<div class="ext-chat-title">${title}</div>
      <div class="ext-chat-tools">
        ${context ? html`<span>${context.name?.trim() || context.scopeId}</span>` : ""}
        ${
          state.scope
            ? html`<button
                class="ext-signout"
                type="button"
                ?disabled=${state.sending || state.polling}
                @click=${() => startNewSession()}
              >
                New conversation
              </button>`
            : ""
        }
        ${
          bots.length
            ? html`<label
                >Bot
                <select
                  class="ext-select"
                  aria-label="Bot"
                  ?disabled=${state.sending || state.polling}
                  .value=${state.bot}
                  @change=${(event: Event) => void changeBot((event.target as HTMLSelectElement).value)}
                >
                  ${bots.map((bot) => html`<option value=${botValue(bot.id)}>${bot.name}</option>`)}
                </select></label
              >`
            : html`<span class="ext-empty">No bots are enabled</span>`
        }
      </div>`,
    host,
  );
}

function drawTranscript() {
  const host = q("ext-transcript");
  if (!host) return;
  if (state.loadingSession) {
    render(html`<div class="ext-empty">Loading conversation…</div>`, host);
    return;
  }
  if (!state.session && !state.newSession) {
    render(
      html`<div class="ext-empty">
        Choose a permitted conversation on the left, or start a new conversation in one of your shared scopes.
      </div>`,
      host,
    );
    return;
  }
  const messages = state.items.map(itemText).filter((item): item is NonNullable<typeof item> => Boolean(item));
  if (!messages.length) {
    render(html`<div class="ext-empty">No messages yet. Say hello below.</div>`, host);
    return;
  }
  render(
    html`${messages.map(
      (message) =>
        html`<div class="ext-msg ${message.role}">
          <div class="ext-msg-meta">
            ${message.role === "user" ? message.name || "You" : state.me?.botName || "Assistant"}
          </div>
          <div dir="auto">${message.text}</div>
        </div>`,
    )}`,
    host,
  );
  host.scrollTop = host.scrollHeight;
}

function drawStatus() {
  const status = q("ext-status");
  if (status) status.textContent = state.error;
  const input = q<HTMLTextAreaElement>("ext-input");
  const button = q<HTMLButtonElement>("ext-send");
  const enabled = Boolean(
    state.me && state.scope && state.session && !state.sending && !state.polling && botAllowed(selectedBotId()),
  );
  if (input) {
    input.disabled = !enabled;
    let placeholder = "Write a message";
    if (!state.scope) placeholder = "Select a shared conversation first";
    else if (!state.session) placeholder = "Start or open a conversation";
    else if (state.polling) placeholder = "Waiting for a reply…";
    input.placeholder = placeholder;
  }
  if (button) button.disabled = !enabled || !state.draft.trim();
}

function drawAll() {
  drawContexts();
  drawSessions();
  drawChatHead();
  drawTranscript();
  drawStatus();
}

async function loadContexts() {
  try {
    const result = await api<{ contexts: ExternalContext[] }>("/api/contexts");
    state.contexts = result.contexts ?? [];
    if (!state.scope && state.contexts.length) {
      state.scope = state.contexts[0]!.scopeId;
      drawContexts();
      await loadSessions();
      return;
    }
    drawAll();
  } catch (error) {
    setError(error, "Couldn't load shared conversations.");
  }
}

async function loadSessions() {
  if (!state.scope) return;
  state.loadingSessions = true;
  drawSessions();
  try {
    const scope = state.scope;
    const result = await api<{ sessions: ExternalSession[] }>(
      `/api/sessions?principalId=${encodeURIComponent(state.me?.user ?? "")}&scope=${encodeURIComponent(scope)}&status=active`,
    );
    if (state.scope !== scope) return;
    state.sessions = result.sessions ?? [];
  } catch (error) {
    setError(error, "Couldn't load conversations.");
  } finally {
    state.loadingSessions = false;
    drawSessions();
  }
}

async function selectContext(scopeId: string) {
  if (state.scope === scopeId) return;
  state.scope = scopeId;
  resetSelection();
  state.error = "";
  state.bot = defaultBot();
  drawContexts();
  drawChatHead();
  drawTranscript();
  drawStatus();
  await loadSessions();
}

async function loadDetail(sessionId: string, quiet = false) {
  if (!quiet) {
    state.loadingSession = true;
    drawTranscript();
  }
  const detail = await api<SessionDetail>(
    `/api/sessions/${encodeURIComponent(sessionId)}?viewer=${encodeURIComponent(state.me?.user ?? "")}&tailTurns=50`,
  );
  if (state.session?.id !== detail.session.id) return detail;
  state.session = detail.session;
  state.items = detail.items ?? [];
  return detail;
}

async function openSession(sessionId: string) {
  if (state.sending || state.polling) return;
  state.newSession = false;
  state.error = "";
  state.loadingSession = true;
  state.session = { id: sessionId, threadRef: "", scopeId: state.scope ?? "" };
  drawSessions();
  drawChatHead();
  drawTranscript();
  drawStatus();
  try {
    const detail = await loadDetail(sessionId);
    if (state.session?.id !== sessionId) return;
    state.session = detail.session;
    state.items = detail.items ?? [];
    if (!state.sessions.some((session) => session.id === detail.session.id))
      state.sessions = [detail.session, ...state.sessions];
    const currentBot = botValue(detail.session.personaId ?? null);
    state.bot = botAllowed(detail.session.personaId ?? null) ? currentBot : defaultBot();
  } catch (error) {
    state.session = null;
    setError(error, "Couldn't load that conversation.");
    drawSessions();
  } finally {
    state.loadingSession = false;
    drawAll();
  }
}

async function createSession() {
  if (!state.scope || state.sending || state.polling) return;
  if (!botAllowed(selectedBotId())) {
    state.error = "No bot is enabled for your account in this conversation.";
    drawStatus();
    return;
  }
  state.sending = true;
  state.error = "";
  drawChatHead();
  drawStatus();
  try {
    const result = await api<{ session: ExternalSession }>("/api/sessions", {
      method: "POST",
      body: JSON.stringify({ principalId: state.me?.user, scopeId: state.scope }),
    });
    state.session = result.session;
    state.newSession = false;
    state.items = [];
    if (selectedBotId() !== null) {
      await api(`/api/sessions/${encodeURIComponent(result.session.id)}/persona`, {
        method: "PUT",
        body: JSON.stringify({ principalId: state.me?.user, personaId: selectedBotId() }),
      });
    }
    await loadSessions();
    await openSession(result.session.id);
  } catch (error) {
    state.session = null;
    setError(error, "Couldn't start a conversation.");
  } finally {
    state.sending = false;
    drawAll();
  }
}

function startNewSession() {
  if (!state.scope || state.sending || state.polling) return;
  state.session = null;
  state.items = [];
  state.newSession = true;
  state.error = "";
  state.bot = botAllowed(selectedBotId()) ? state.bot : defaultBot();
  drawAll();
}

async function changeBot(value: string) {
  if (state.bot === value) return;
  const next = value === "default" ? null : value;
  if (!botAllowed(next)) return;
  if (!state.session || state.newSession) {
    state.bot = value;
    drawChatHead();
    drawStatus();
    return;
  }
  state.bot = value;
  drawChatHead();
  try {
    await api(`/api/sessions/${encodeURIComponent(state.session.id)}/persona`, {
      method: "PUT",
      body: JSON.stringify({ principalId: state.me?.user, personaId: next }),
    });
    state.session = { ...state.session, personaId: next ?? undefined };
  } catch (error) {
    setError(error, "Couldn't switch bots.");
    const detail = await loadDetail(state.session.id, true).catch(() => null);
    state.bot = botAllowed(detail?.session.personaId ?? null)
      ? botValue(detail?.session.personaId ?? null)
      : defaultBot();
    drawChatHead();
  }
}

async function send() {
  const text = state.draft.trim();
  if (!text || state.sending || state.polling) return;
  if (!state.scope) return;
  if (!state.session) {
    if (!state.newSession) return;
    await createSession();
    if (!state.session) return;
  }
  if (!botAllowed(state.session.personaId ?? selectedBotId())) {
    state.error = "The selected bot isn't enabled for your account.";
    drawStatus();
    return;
  }
  state.sending = true;
  state.error = "";
  state.draft = "";
  const input = q<HTMLTextAreaElement>("ext-input");
  if (input) input.value = "";
  drawStatus();
  const sessionId = state.session.id;
  const baseline = Math.max(0, ...state.items.map((item) => item.seq));
  try {
    await api("/api/turn", {
      method: "POST",
      body: JSON.stringify({
        principalId: state.me?.user,
        threadRef: state.session.threadRef,
        scopeId: state.session.scopeId,
        text,
      }),
    });
    state.polling = true;
    state.sending = false;
    drawStatus();
    const started = Date.now();
    let replied = false;
    while (Date.now() - started < 120_000) {
      await sleep(1000);
      if (state.session?.id !== sessionId) return;
      const detail = await loadDetail(sessionId, true);
      if (state.session?.id !== sessionId) return;
      state.session = detail.session;
      state.items = detail.items ?? [];
      drawTranscript();
      replied = state.items.some((item) => item.seq > baseline && item.kind === "AgentMessage" && !item.variant);
      if (replied && !detail.session.working) break;
      if (!detail.session.working && Date.now() - started > 4000) break;
    }
    if (!replied) {
      state.error = "No reply was added yet. Refresh the conversation to check again.";
    }
  } catch (error) {
    setError(error, "Couldn't send that message.");
  } finally {
    state.sending = false;
    state.polling = false;
    drawAll();
  }
}

async function signOut() {
  try {
    const response = await fetch(withBase("/auth/logout"), {
      method: "POST",
      headers: { accept: "application/json" },
    });
    if (!response.ok) await fetch(withBase("/signout"), { method: "POST", headers: { accept: "application/json" } });
  } catch {
    await fetch(withBase("/signout"), { method: "POST", headers: { accept: "application/json" } }).catch(
      () => undefined,
    );
  }
  location.reload();
}

export function mountExternalApp(me: ExternalMe): void {
  const host = root();
  if (!host) return;
  state.me = me;
  state.bot = defaultBot();
  document.body.classList.add("external-mode");
  document.title = `${me.botName || "Assistant"} · External access`;
  render(
    html`<header class="ext-header">
        <div class="ext-brand">
          <span>${me.botName || "Assistant"}</span>
          <span class="ext-badge">External access</span>
        </div>
        <div class="ext-user">
          <span>${me.displayName || me.user}</span>
          <button class="ext-signout" type="button" @click=${() => void signOut()}>Sign out</button>
        </div>
      </header>
      <div class="ext-layout">
        <aside class="ext-side">
          <h2>Shared conversations</h2>
          <div id="ext-contexts"></div>
          <h2>Conversations</h2>
          <div id="ext-sessions"></div>
        </aside>
        <main class="ext-main">
          <div id="ext-chat-head" class="ext-chat-head"></div>
          <div id="ext-transcript" class="ext-transcript"></div>
          <div id="ext-status" class="ext-status"></div>
          <form
            class="ext-composer"
            @submit=${(event: Event) => {
              event.preventDefault();
              void send();
            }}
          >
            <textarea
              id="ext-input"
              rows="1"
              @input=${(event: Event) => {
                state.draft = (event.target as HTMLTextAreaElement).value;
                drawStatus();
              }}
              @keydown=${(event: KeyboardEvent) => {
                if (event.key === "Enter" && !event.shiftKey) {
                  event.preventDefault();
                  void send();
                }
              }}
            ></textarea>
            <button id="ext-send" type="submit" ?disabled=${true}>Send</button>
          </form>
        </main>
      </div>`,
    host,
  );
  drawAll();
  void loadContexts();
}
