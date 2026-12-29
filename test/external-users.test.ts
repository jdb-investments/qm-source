import "./support/auto-fake-sprites.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { createInsecureTestServer } from "../src/api/server.ts";
import { buildApp, testCore } from "./support/build-app.ts";
import { testConfig } from "./support/test-config.ts";
import { browserSessionCookie, browserSessionDeps } from "./support/browser-session.ts";
import { personalScope, scopeId } from "../src/types.ts";
import { testTenant as tenant } from "./support/test-tenant.ts";

const ALICE = "admin-alice@default-org";
const SECRET = "external-users-test-secret".repeat(2);
const DAY_MS = 24 * 60 * 60 * 1000;

function start() {
  const built = buildApp(testConfig({ dataDir: mkdtempSync(join(tmpdir(), "external-users-")) }));
  const server = createInsecureTestServer(built.app, {
    ...testCore(built),
    portalUrl: browserSessionDeps.portalUrl,
    portalIdentitySecret: SECRET,
    portalSession: browserSessionDeps.portalSession,
    brandingDefault: { selfLabel: "Jeeves" },
    web: { me: { suggestedActivities: [] }, shell: { release: async () => undefined } } as any,
  });
  server.listen(0);
  const base = `http://localhost:${(server.address() as AddressInfo).port}`;
  return { base, built, close: () => new Promise<void>((r) => server.close(() => r())) };
}

const invite = (base: string, body: unknown) =>
  fetch(`${base}/v1/admin/external-users`, {
    method: "POST",
    headers: { "x-admin-actor": ALICE, "content-type": "application/json" },
    body: JSON.stringify(body),
  });

test("restricted external invite, web me, contexts, sessions, and turn admission", async () => {
  const s = start();
  try {
    const email = "partner@example.com";
    const r = await invite(s.base, {
      email,
      expiresAt: Date.now() + 7 * DAY_MS,
      conversations: ["channel:C1"],
      defaultBot: true,
    });
    assert.equal(r.status, 200);
    const body: any = await r.json();
    assert.equal(body.member.kind, "external");
    assert.deepEqual(body.member.conversations, ["channel:C1"]);
    assert.equal(body.member.defaultBot, true);
    assert.equal(s.built.identity.classify(email).type, "external");

    const cookie = browserSessionCookie(email);
    const me = await fetch(`${s.base}/me`, { headers: { cookie } });
    assert.equal(me.status, 200);
    const meBody: any = await me.json();
    assert.equal(meBody.external, true);
    assert.deepEqual(meBody.allowedBots, [{ id: null, name: "Jeeves" }]);

    const contexts = (await (await fetch(`${s.base}/api/contexts`, { headers: { cookie } })).json()) as any;
    assert.deepEqual(
      contexts.contexts.map((c: any) => c.scopeId),
      ["channel:C1"],
    );

    const denied = await fetch(`${s.base}/api/files?principalId=${encodeURIComponent(email)}`, {
      headers: { cookie },
    });
    assert.equal(denied.status, 403);

    const created = await fetch(`${s.base}/api/sessions`, {
      method: "POST",
      headers: { cookie, origin: browserSessionDeps.portalUrl, "content-type": "application/json" },
      body: JSON.stringify({ principalId: email, scopeId: "channel:C1" }),
    });
    assert.equal(created.status, 201);
    const session = ((await created.json()) as any).session;
    assert.equal(session.scopeId, "channel:C1");

    const detail = await fetch(
      `${s.base}/api/sessions/${encodeURIComponent(session.id)}?viewer=${encodeURIComponent(email)}`,
      { headers: { cookie } },
    );
    assert.equal(detail.status, 200);
    assert.equal(((await detail.json()) as any).session.id, session.id);
    const list = await fetch(
      `${s.base}/api/sessions?principalId=${encodeURIComponent(email)}&scope=${encodeURIComponent("channel:C1")}`,
      { headers: { cookie } },
    );
    assert.equal(list.status, 200);

    const turn = await fetch(`${s.base}/api/turn`, {
      method: "POST",
      headers: { cookie, origin: browserSessionDeps.portalUrl, "content-type": "application/json" },
      body: JSON.stringify({
        principalId: email,
        threadRef: session.threadRef,
        scopeId: "channel:C1",
        text: "hello from outside",
      }),
    });
    assert.equal(turn.status, 202);

    const badScope = await fetch(`${s.base}/api/turn`, {
      method: "POST",
      headers: { cookie, origin: browserSessionDeps.portalUrl, "content-type": "application/json" },
      body: JSON.stringify({
        principalId: email,
        threadRef: session.threadRef,
        scopeId: "channel:C2",
        text: "nope",
      }),
    });
    assert.equal(badScope.status, 403);

    const attachment = await fetch(`${s.base}/api/turn`, {
      method: "POST",
      headers: { cookie, origin: browserSessionDeps.portalUrl, "content-type": "application/json" },
      body: JSON.stringify({
        principalId: email,
        threadRef: session.threadRef,
        scopeId: "channel:C1",
        text: "file",
        attachments: [{ name: "a.txt", blobId: "blob-1" }],
      }),
    });
    assert.equal(attachment.status, 403);

    const updated = await fetch(`${s.base}/v1/admin/external-users/${encodeURIComponent(email)}/access`, {
      method: "PUT",
      headers: { "x-admin-actor": ALICE, "content-type": "application/json" },
      body: JSON.stringify({ conversations: ["channel:C1"], defaultBot: false }),
    });
    assert.equal(updated.status, 200);
    const noDefault = await fetch(`${s.base}/api/turn`, {
      method: "POST",
      headers: { cookie, origin: browserSessionDeps.portalUrl, "content-type": "application/json" },
      body: JSON.stringify({
        principalId: email,
        threadRef: session.threadRef,
        scopeId: "channel:C1",
        text: "no default bot",
      }),
    });
    assert.equal(noDefault.status, 403);
  } finally {
    await s.close();
  }
});

test("adding an external user to a shared chat records and removes their conversation grant", async () => {
  const s = start();
  try {
    const email = "chatguest@example.com";
    assert.equal(
      (
        await invite(s.base, {
          email,
          expiresAt: Date.now() + 7 * DAY_MS,
          conversations: [],
        })
      ).status,
      200,
    );
    const owner = "owner@default-org";
    const started = await s.built.app.spawnSession(owner, { scopeId: personalScope(owner) });
    assert.ok(started);
    const session = started!.session;
    const added = await s.built.app.addSessionParticipants(tenant, session.id, owner, [email], [email]);
    assert.equal(added.status, "ok");
    const scope = scopeId("group", session.threadRef);
    assert.ok(s.built.identity.externalMember(email)?.conversations?.includes(scope));
    const removed = await s.built.app.removeSessionParticipant(tenant, session.id, owner, email);
    assert.equal(removed.status, "ok");
    assert.equal(s.built.identity.externalMember(email)?.conversations?.includes(scope), false);
  } finally {
    await s.close();
  }
});

test("an external turn executes through the orchestrator with the default bot", async () => {
  const s = start();
  try {
    const email = "runner@example.com";
    assert.equal(
      (
        await invite(s.base, {
          email,
          expiresAt: Date.now() + 7 * DAY_MS,
          conversations: ["channel:C1"],
          defaultBot: true,
        })
      ).status,
      200,
    );
    const started = await s.built.app.spawnSession(email, { scopeId: "channel:C1" as any });
    assert.ok(started);
    const result = await s.built.app.turn({
      surface: "web",
      actor: { externalId: email },
      conversation: {
        kind: "channel",
        channelRef: "C1",
        threadRef: started!.session.threadRef,
      },
      text: "hello",
      origin: { kind: "human" },
    });
    assert.notEqual(result.status, "refused");
    assert.equal(result.status, "ok");
  } finally {
    await s.close();
  }
});

test("external users can use explicitly shared bots and cannot switch to unshared ones", async () => {
  const s = start();
  try {
    const email = "botguest@example.com";
    const owner = "owner@default-org";
    assert.equal(
      (await invite(s.base, { email, expiresAt: Date.now() + 7 * DAY_MS, conversations: ["channel:C1"] })).status,
      200,
    );
    const desk = await s.built.app.personas!.create(owner, {
      name: "Desk Bot",
      description: "",
      instructions: "Be concise.",
      icon: { kind: "emoji", value: "🤖" },
      access: [
        { scopeId: personalScope(owner), role: "owner" },
        { scopeId: personalScope(email), role: "read" },
      ],
    });
    assert.equal(desk.status, "ok");
    const hidden = await s.built.app.personas!.create(owner, {
      name: "Hidden Bot",
      description: "",
      instructions: "Hidden.",
      icon: { kind: "emoji", value: "🔒" },
      access: [{ scopeId: personalScope(owner), role: "owner" }],
    });
    assert.equal(hidden.status, "ok");
    const personaId = desk.status === "ok" ? desk.value.id : "";

    const cookie = browserSessionCookie(email);
    const me: any = await (await fetch(`${s.base}/me`, { headers: { cookie } })).json();
    assert.deepEqual(me.allowedBots, [{ id: personaId, name: "Desk Bot" }]);

    const created = await fetch(`${s.base}/api/sessions`, {
      method: "POST",
      headers: { cookie, origin: browserSessionDeps.portalUrl, "content-type": "application/json" },
      body: JSON.stringify({ principalId: email, scopeId: "channel:C1" }),
    });
    assert.equal(created.status, 201);
    const session = ((await created.json()) as any).session;

    const deniedBot = await fetch(`${s.base}/api/sessions/${encodeURIComponent(session.id)}/persona`, {
      method: "PUT",
      headers: { cookie, origin: browserSessionDeps.portalUrl, "content-type": "application/json" },
      body: JSON.stringify({ principalId: email, personaId: hidden.status === "ok" ? hidden.value.id : "" }),
    });
    assert.equal(deniedBot.status, 403);

    const selected = await fetch(`${s.base}/api/sessions/${encodeURIComponent(session.id)}/persona`, {
      method: "PUT",
      headers: { cookie, origin: browserSessionDeps.portalUrl, "content-type": "application/json" },
      body: JSON.stringify({ principalId: email, personaId }),
    });
    assert.equal(selected.status, 200);

    const result = await s.built.app.turn({
      surface: "web",
      actor: { externalId: email },
      conversation: { kind: "channel", channelRef: "C1", threadRef: session.threadRef },
      text: "hello bot",
      origin: { kind: "human" },
    });
    assert.equal(result.status, "ok");
  } finally {
    await s.close();
  }
});
