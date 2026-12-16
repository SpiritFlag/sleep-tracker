import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test, { type TestContext } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { z } from "zod";
import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { GET as issuerMetadata } from "../src/app/.well-known/oauth-authorization-server/route";
import { GET as rootMetadata } from "../src/app/.well-known/oauth-protected-resource/route";
import { GET as resourceMetadata } from "../src/app/.well-known/oauth-protected-resource/mcp/route";
import {
  issuer,
  mcpConfig,
  resource,
  withSleepAuth,
} from "../src/lib/mcp-auth";
import { createSleepMcpHandler } from "../src/lib/mcp-server";

const chatGpt = "https://chatgpt.com/oauth/client.json";
const muse = "MuseTestClient";
const env = {
  VERCEL: "1",
  VERCEL_ENV: "production",
  NODE_ENV: "production",
  APP_URL: "https://sleep-tracker.spiritflag.work",
  CLERK_OAUTH_ALLOWED_CLIENT_IDS: ` ${chatGpt}, ${muse} `,
  CLERK_SECRET_KEY: "sk_live_fixture",
  NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_live_fixture",
  OWNER_CLERK_USER_ID: "user_Owner",
  DATABASE_URL: "postgres://fixture.invalid",
} as const;

function configure(t: TestContext) {
  const previous = process.env;
  process.env = { ...previous, ...env };
  t.after(() => {
    process.env = previous;
  });
}

function token(clientId: string) {
  return {
    clientId,
    subject: env.OWNER_CLERK_USER_ID,
    scopes: ["profile"],
    aud: [resource.href],
    expired: false,
    revoked: false,
    expiration: Date.now() / 1000 + 600,
  };
}

test("MCP requires the production deployment, owner, live Clerk and two explicit clients", async (t) => {
  assert.deepEqual(mcpConfig(env)?.ids, new Set([chatGpt, muse]));
  for (const change of [
    { VERCEL: undefined },
    { VERCEL_ENV: "preview" },
    { APP_URL: "https://other.example" },
    { DATABASE_URL: "" },
    { OWNER_CLERK_USER_ID: "" },
    { CLERK_SECRET_KEY: "sk_test_fixture" },
    { NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_test_fixture" },
  ])
    assert.equal(mcpConfig({ ...env, ...change }), undefined);
  for (const list of [
    undefined,
    "",
    chatGpt,
    muse,
    "a,b",
    chatGpt + ",*",
    chatGpt + ",[SENSITIVE]",
    chatGpt + ",<MUSE_CLIENT_ID>",
    env.CLERK_OAUTH_ALLOWED_CLIENT_IDS + ",another",
  ]) {
    assert.equal(
      mcpConfig({ ...env, CLERK_OAUTH_ALLOWED_CLIENT_IDS: list }),
      undefined,
    );
  }
  configure(t);
  process.env.VERCEL_ENV = "preview";
  const handler = withSleepAuth(
    async () => assert.fail(),
    async () => assert.fail(),
  );
  assert.equal((await handler(new Request(resource))).status, 503);
  assert.equal(resourceMetadata().status, 503);
  assert.equal((await issuerMetadata()).status, 503);
});

test("discovery advertises the pinned audience and only the shared Clerk issuer", async (t) => {
  configure(t);
  for (const get of [rootMetadata, resourceMetadata]) {
    const response = get();
    assert.equal(response.headers.get("access-control-allow-origin"), "*");
    const data = await response.json();
    assert.equal(data.resource, "https://sleep-tracker.spiritflag.work/mcp");
    assert.deepEqual(data.authorization_servers, [
      "https://clerk.spiritflag.work",
    ]);
    assert.deepEqual(data.scopes_supported, ["profile", "offline_access"]);
    assert.deepEqual(data.bearer_methods_supported, ["header"]);
    assert.doesNotMatch(
      JSON.stringify(data),
      /MuseTestClient|user_Owner|fixture/,
    );
  }
  const upstream = {
    issuer,
    authorization_endpoint: issuer + "/oauth/authorize",
  };
  const mock = t.mock.method(globalThis, "fetch", async (url: string) => {
    assert.equal(url, issuer + "/.well-known/oauth-authorization-server");
    return Response.json(upstream);
  });
  assert.deepEqual(await (await issuerMetadata()).json(), upstream);
  mock.mock.mockImplementation(async () =>
    Response.json({ issuer: "https://other.example" }),
  );
  assert.equal((await issuerMetadata()).status, 503);
});

test("session cookies, unexpected origins and untrusted tokens never reach the MCP handler", async (t) => {
  configure(t);
  let calls = 0;
  let checks = 0;
  const handle = async () => {
    calls++;
    return new Response(null, { status: 204 });
  };
  const handler = withSleepAuth(handle, async () => {
    checks++;
    return token(chatGpt);
  });
  const unauthed = await handler(
    new Request("https://alias.example/mcp", {
      headers: {
        cookie: "__session=fixture",
        "x-forwarded-host": "alias.example",
      },
    }),
  );
  assert.equal(unauthed.status, 401);
  assert.ok(
    unauthed.headers
      .get("www-authenticate")
      ?.includes(resource.origin + "/.well-known/oauth-protected-resource/mcp"),
  );
  assert.equal(unauthed.headers.get("cache-control"), "private, no-store");
  const denied = await handler(
    new Request(resource, {
      headers: {
        origin: "https://other.example",
        authorization: "Bearer test",
      },
    }),
  );
  assert.equal(denied.status, 403);
  const preflight = await handler(
    new Request(resource, {
      method: "OPTIONS",
      headers: { origin: "https://chatgpt.com" },
    }),
  );
  assert.equal(preflight.status, 204);
  assert.equal(
    preflight.headers.get("access-control-allow-origin"),
    "https://chatgpt.com",
  );
  assert.equal(checks, 0);

  const request = () =>
    new Request(resource, { headers: { authorization: "Bearer test" } });
  for (const change of [
    { subject: "user_Other" },
    { clientId: "unlisted" },
    { clientId: muse.toLowerCase() },
    { aud: undefined },
    { aud: ["https://daybook.spiritflag.work/mcp"] },
    { aud: [resource.href + "/"] },
    { expired: true },
    { revoked: true },
    { expiration: null },
    { expiration: 1 },
    { expiration: NaN },
  ]) {
    const reject = withSleepAuth(handle, async () => ({
      ...token(muse),
      ...change,
    }));
    assert.equal((await reject(request())).status, 401);
  }
  const failure = withSleepAuth(handle, async () => {
    throw Error("private provider error");
  });
  const response = await failure(request());
  assert.equal(response.status, 401);
  assert.doesNotMatch(await response.text(), /private provider error/);
  const noScope = withSleepAuth(handle, async () => ({
    ...token(muse),
    scopes: ["offline_access"],
  }));
  const insufficient = await noScope(request());
  assert.equal(insufficient.status, 403);
  assert.match(
    insufficient.headers.get("www-authenticate") ?? "",
    /insufficient_scope/,
  );
  assert.equal(calls, 0);
});

test("ChatGPT and Muse manage sleep and daily CPAP usage through authenticated MCP tools", async (t) => {
  configure(t);
  const now = Date.parse("2026-12-15T14:00:00+09:00");
  const pg = new PGlite();
  t.after(() => pg.close());
  for (const migration of [
    "001-initial",
    "002-cpap",
    "003-insomnia",
    "004-timezone",
  ]) {
    await pg.exec(
      await readFile(
        new URL(`../db/${migration}.sql`, import.meta.url),
        "utf8",
      ),
    );
  }
  await pg.exec(
    "INSERT INTO cpap_daily (usage_date, minutes) VALUES ('2026-12-01', 125)",
  );
  let queries = 0;
  let fail = false;
  const server = createSleepMcpHandler(
    {
      async query(sql, values) {
        queries++;
        if (fail) throw Error("private database error");
        return pg.query<Record<string, unknown>>(sql, values);
      },
    },
    () => now,
  );
  const handler = withSleepAuth(server, async (bearer, audience) => {
    assert.equal(audience, resource.href);
    return token(bearer === "chatgpt-test" ? chatGpt : muse);
  });
  for (const bearer of ["chatgpt-test", "muse-test"]) {
    const client = new Client({ name: bearer, version: "1" });
    t.after(() => client.close());
    await client.connect(
      new StreamableHTTPClientTransport(resource, {
        requestInit: {
          headers: {
            authorization: "Bearer " + bearer,
            ...(bearer === "chatgpt-test"
              ? { origin: "https://chatgpt.com" }
              : {}),
          },
        },
        fetch: (url, init) => handler(new Request(url, init)),
      }),
    );
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map((tool) => tool.name).sort(), [
      "create_sleep_session",
      "get_cpap_month",
      "get_sleep_summary",
      "list_sleep_sessions",
      "save_cpap_usage",
      "trash_sleep_session",
    ]);
    const draft = {
      start: "2026-12-14T23:00:00+09:00",
      end: "2026-12-15T06:00:00+09:00",
      type: "night",
      note: "private memo",
    };
    const create = await client.callTool({
      name: "create_sleep_session",
      arguments: draft,
    });
    assert.equal(create.isError, undefined);
    assert.doesNotMatch(JSON.stringify(create), /private memo/);
    const target = z
      .object({ id: z.uuid(), version: z.literal(1) })
      .parse(create.structuredContent);
    const { id } = target;
    for (const tool of tools) {
      const replaces = ["trash_sleep_session", "save_cpap_usage"].includes(
        tool.name,
      );
      const write = replaces || tool.name === "create_sleep_session";
      assert.equal(tool.annotations?.readOnlyHint, !write);
      assert.equal(tool.annotations?.destructiveHint, replaces);
      assert.deepEqual(tool._meta?.securitySchemes, [
        { type: "oauth2", scopes: ["profile"] },
      ]);
      if (write) continue;
      const result = await client.callTool({ name: tool.name, arguments: {} });
      assert.equal(result.isError, undefined);
      assert.doesNotMatch(
        JSON.stringify(result),
        /private memo|user_Owner|fixture/,
      );
      const data = result.structuredContent as Record<string, unknown>;
      assert.equal(data.timeZone, "Asia/Seoul");
      if (tool.name === "get_sleep_summary")
        assert.equal(data.totalSleepMinutes, 420);
      if (tool.name === "get_cpap_month") assert.equal(data.totalMinutes, 125);
      if (tool.name === "list_sleep_sessions") {
        assert.match(JSON.stringify(data), /23:00:00.000\+09:00/);
        const [entry] = data.sessions as { id: string; version: number }[];
        assert.deepEqual({ id: entry.id, version: entry.version }, target);
      }
    }
    const date = bearer === "chatgpt-test" ? "2026-12-14" : "2026-12-15";
    const usage = { date, minutes: 315, version: 0 };
    await t.test(
      `${bearer} saves, replaces and re-reads the day's total with version checks`,
      async () => {
        const save = (args: typeof usage) =>
          client.callTool({ name: "save_cpap_usage", arguments: args });
        const get = async (expectedTotal: number) => {
          const month = await client.callTool({
            name: "get_cpap_month",
            arguments: { month: "2026-12" },
          });
          const result = z
            .object({
              totalMinutes: z.number(),
              daily: z.array(
                z.object({
                  date: z.string(),
                  minutes: z.number(),
                  version: z.number(),
                }),
              ),
            })
            .parse(month.structuredContent);
          assert.equal(result.totalMinutes, expectedTotal);
          return result.daily.find((entry) => entry.date === date)!;
        };
        const initial = await get(125);
        assert.deepEqual(initial, { date, minutes: 0, version: 0 });
        const created = await save({ ...initial, minutes: 315 });
        assert.partialDeepStrictEqual(created.structuredContent, {
          date,
          minutes: 315,
          version: 1,
        });
        assert.equal((await save(usage)).isError, true);
        const current = await get(440);
        assert.deepEqual(current, { date, minutes: 315, version: 1 });
        const updated = await save({ ...current, minutes: 360 });
        assert.partialDeepStrictEqual(updated.structuredContent, {
          date,
          minutes: 360,
          version: 2,
        });
        const stale = await save({ ...current, minutes: 10 });
        assert.equal(stale.isError, true);
        assert.match(JSON.stringify(stale.content), /get_cpap_month/);
        const latest = await get(485);
        assert.deepEqual(latest, { date, minutes: 360, version: 2 });
        await save({ ...latest, minutes: 0 });
        assert.deepEqual(await get(125), { date, minutes: 0, version: 3 });
      },
    );
    const before = queries;
    for (const args of [
      { ownerId: "user_Other" },
      { from: "2026-02-30" },
      { from: "2026-12-10", to: "2026-12-09" },
    ]) {
      const invalid = await client.callTool({
        name: "get_sleep_summary",
        arguments: args,
      });
      assert.equal(invalid.isError, true);
    }
    for (const [name, args] of [
      ["create_sleep_session", { ...draft, ownerId: "user_Other" }],
      ["create_sleep_session", { ...draft, action: "purge" }],
      ["create_sleep_session", { ...draft, timezone: "Asia/Kuala_Lumpur" }],
      ["create_sleep_session", { start: draft.start }],
      ["trash_sleep_session", { ...target, action: "purge" }],
      ["trash_sleep_session", { id }],
      ["save_cpap_usage", { date, minutes: 120 }],
      ["save_cpap_usage", { ...usage, ownerId: "user_Other" }],
      ["save_cpap_usage", { ...usage, minutes: 1441 }],
      ["save_cpap_usage", { ...usage, date: "2026-12-16" }],
    ] as const) {
      assert.equal(
        (await client.callTool({ name, arguments: args })).isError,
        true,
      );
    }
    assert.equal(queries, before);
    const trash = await client.callTool({
      name: "trash_sleep_session",
      arguments: target,
    });
    assert.equal(trash.isError, undefined);
    assert.partialDeepStrictEqual(trash.structuredContent, {
      id,
      trashed: true,
    });
    const list = await client.callTool({
      name: "list_sleep_sessions",
      arguments: {},
    });
    assert.partialDeepStrictEqual(list.structuredContent, { sessions: [] });
    const stored = await pg.query(
      "SELECT note, deleted_at IS NOT NULL AS trashed FROM sleep_sessions WHERE id = $1",
      [id],
    );
    assert.deepEqual(stored.rows, [{ note: "private memo", trashed: true }]);
    const travel = await client.callTool({
      name: "create_sleep_session",
      arguments: {
        start: "2026-12-14T11:30:00+08:00",
        end: "2026-12-14T12:10:00+08:00",
        timezone: "Asia/Kuala_Lumpur",
      },
    });
    assert.equal(travel.isError, undefined);
    const travelRef = z
      .object({ id: z.uuid(), version: z.literal(1) })
      .parse(travel.structuredContent);
    const localDay = { from: "2026-12-14" };
    const localList = await client.callTool({
      name: "list_sleep_sessions",
      arguments: localDay,
    });
    assert.partialDeepStrictEqual(localList.structuredContent, {
      sessions: [
        {
          ...travelRef,
          timezone: "Asia/Kuala_Lumpur",
          start: "2026-12-14T12:30:00.000+09:00",
          end: "2026-12-14T13:10:00.000+09:00",
          localStart: "2026-12-14T11:30:00.000+08:00",
          localEnd: "2026-12-14T12:10:00.000+08:00",
          attributedDate: "2026-12-14",
          durationMinutes: 40,
        },
      ],
    });
    const localSummary = await client.callTool({
      name: "get_sleep_summary",
      arguments: localDay,
    });
    assert.partialDeepStrictEqual(localSummary.structuredContent, {
      totalSleepMinutes: 40,
      recordedDays: 1,
    });
    await client.callTool({ name: "trash_sleep_session", arguments: travelRef });
    fail = true;
    for (const [name, args] of [
      ["get_cpap_month", {}],
      ["save_cpap_usage", usage],
      ["create_sleep_session", draft],
      ["trash_sleep_session", target],
    ] as const) {
      const error = await client.callTool({ name, arguments: args });
      assert.equal(error.isError, true);
      assert.doesNotMatch(JSON.stringify(error), /private database error/);
    }
    fail = false;
  }
});
