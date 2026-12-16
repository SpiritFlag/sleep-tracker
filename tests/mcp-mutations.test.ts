import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { handle } from "../src/lib/api";
import { readCpap, saveCpap } from "../src/lib/cpap-store";
import {
  createSleepSession,
  saveCpapUsage,
  trashSleepSession,
} from "../src/lib/mcp-mutations";
import { QueryInputError } from "../src/lib/mcp-queries";
import { mutate, readSessions, type Database } from "../src/lib/store";

const now = Date.parse("2026-12-16T14:00:00+09:00");
const interval = {
  start: "2026-12-15T23:00:00+09:00",
  end: "2026-12-16T06:00:00+09:00",
};

test("invalid MCP writes fail before database access", async () => {
  const db: Database = { query: async () => assert.fail("unexpected query") };
  for (const args of [
    { ...interval, timezone: "Invalid/City" },
    { ...interval, timezone: "+09:00" },
    { ...interval, timezone: "" },
    { ...interval, timezone: "Asia/Kuala_Lumpur" },
    { ...interval, timezone: "Asia/Seoul", start: "2026-12-15T14:00:00Z" },
    { ...interval, timezone: "Asia/Seoul", end: "2026-12-16T06:00:00+08:00" },
    {
      timezone: "America/New_York",
      start: "2026-03-08T02:30:00-05:00",
      end: null,
    },
    { ...interval, start: "2026-12-15T23:00:00" },
    { ...interval, end: "2026-12-16T06:00:00" },
    { ...interval, start: "2026-02-30T00:00:00Z" },
    { ...interval, start: "2026-12-17T00:00:00Z", end: null },
    { ...interval, end: "2026-12-16T05:00:01Z" },
    { ...interval, end: interval.start },
    { ...interval, end: "2026-12-15T13:00:00Z" },
    { ...interval, end: null, type: "insomnia" as const },
    { ...interval, note: "x".repeat(10001) },
  ])
    await assert.rejects(createSleepSession(args, now, db), QueryInputError);
  // A missing end must not accidentally start a running session.
  await assert.rejects(
    // @ts-expect-error malformed tool arguments
    createSleepSession({ start: interval.start }, now, db),
    QueryInputError,
  );
  for (const ref of [
    { id: "invalid", version: 1 },
    { id: crypto.randomUUID(), version: 0 },
    { id: crypto.randomUUID(), version: 1.5 },
  ])
    await assert.rejects(trashSleepSession(ref, db), QueryInputError);
});

test("only known write conflicts become public tool errors", async () => {
  for (const code of ["23P01", "23505", "STALE", "OTHER"]) {
    const failure = Object.assign(new Error("private database details"), {
      code,
    });
    const db: Database = {
      async query() {
        throw failure;
      },
    };
    const result =
      code === "STALE"
        ? trashSleepSession({ id: crypto.randomUUID(), version: 1 }, db)
        : createSleepSession(interval, now, db);
    await assert.rejects(result, (error) => {
      if (code === "OTHER") assert.equal(error, failure);
      else {
        assert.ok(error instanceof QueryInputError);
        assert.doesNotMatch(error.message, /private database details/);
      }
      return true;
    });
  }
});

test("Postgres enforces overlap and version checks and preserves trashed MCP records", async () => {
  const pg = new PGlite();
  const db = pg as unknown as Database;
  try {
    for (const migration of [
      "001-initial",
      "002-cpap",
      "003-insomnia",
      "004-timezone",
    ]) {
      const path = new URL(`../db/${migration}.sql`, import.meta.url);
      await pg.exec(await readFile(path, "utf8"));
    }
    const forged = { ...interval, action: "purge", id: crypto.randomUUID() };
    const added = await createSleepSession(forged, now, db);
    assert.notEqual(added.id, forged.id);
    assert.deepEqual(added, { id: added.id, version: 1 });
    const [original] = await readSessions(db);
    assert.equal(original.timezone, "Asia/Seoul");
    assert.equal(original.type, "unspecified");
    assert.equal(original.note, "");
    assert.equal(original.start, "2026-12-15T14:00:00.000Z");
    await assert.rejects(
      createSleepSession(interval, now, db),
      QueryInputError,
    );
    await assert.rejects(
      createSleepSession({ ...interval, end: null }, now, db),
      QueryInputError,
    );

    // Adjacent intervals can be added, including a completed insomnia attempt.
    const attempt = await createSleepSession(
      {
        start: interval.end,
        end: "2026-12-15T22:00:00Z",
        type: "insomnia",
        note: "private note",
      },
      now,
      db,
    );
    assert.deepEqual(attempt, { id: attempt.id, version: 1 });
    const running = { start: "2026-12-15T22:00:00Z", end: null };
    await createSleepSession(running, now, db);
    await assert.rejects(
      createSleepSession(
        { ...running, start: "2026-12-15T23:00:00Z" },
        now,
        db,
      ),
      QueryInputError,
    );

    await mutate(
      {
        ...added,
        action: "update",
        ...interval,
        type: "night",
        note: "edited",
      },
      db,
    );
    await assert.rejects(trashSleepSession(added, db), QueryInputError);
    const edited = { id: added.id, version: 2 };
    assert.deepEqual(await trashSleepSession(edited, db), {
      id: edited.id,
      trashed: true,
    });
    const purge = { ...edited, version: 3, action: "purge" };
    await assert.rejects(trashSleepSession(purge, db), QueryInputError);
    const rows = await readSessions(db);
    assert.equal(rows.length, 3);
    const trashed = rows.find((row) => row.id === added.id);
    assert.ok(trashed?.deletedAt);
    assert.equal(trashed.version, 3);
    assert.equal(trashed.note, "edited");
    assert.equal(
      rows.find((row) => row.id === attempt.id)?.note,
      "private note",
    );
    assert.equal(rows.filter((row) => row.end === null).length, 1);
    const origin = "https://sleep.example";
    const restore = await handle(
      new Request(origin + "/api/sessions", {
        method: "POST",
        headers: { origin, "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "restore",
          id: trashed.id,
          version: trashed.version,
        }),
      }),
      { db, origin, authorize: async () => "owner" },
    );
    assert.equal(restore.status, 200);
    const restored = (await readSessions(db)).find(
      (row) => row.id === added.id,
    );
    assert.deepEqual(restored, { ...trashed, deletedAt: null, version: 4 });
    await assert.rejects(trashSleepSession(edited, db), QueryInputError);
    await trashSleepSession({ id: added.id, version: 4 }, db);
    await createSleepSession(interval, now, db);
    const dst = await createSleepSession(
      {
        timezone: "America/New_York",
        start: "2026-11-01T01:45:00-04:00",
        end: "2026-11-01T01:15:00-05:00",
      },
      now,
      db,
    );
    const saved = (await readSessions(db)).find((row) => row.id === dst.id);
    assert.partialDeepStrictEqual(saved, {
      timezone: "America/New_York",
      start: "2026-11-01T05:45:00.000Z",
      end: "2026-11-01T06:15:00.000Z",
    });
    assert.equal((await pg.query("SELECT * FROM cpap_daily")).rows.length, 0);
  } finally {
    await pg.close();
  }
});

test("MCP CPAP saves follow KST midnight and preserve concurrent web edits and zero usage", async () => {
  const midnight = Date.parse("2026-12-15T15:00:00Z");
  const draft = { date: "2026-12-16", minutes: 1440, version: 0 };
  const unused: Database = {
    query: async () => assert.fail("unexpected query"),
  };
  await assert.rejects(
    saveCpapUsage(draft, midnight - 1, unused),
    QueryInputError,
  );
  for (const invalid of [
    { date: "2026-12-17" },
    { date: "2026-02-29" },
    { minutes: -1 },
    { minutes: 1.5 },
    { minutes: 1441 },
    { version: -1 },
    { version: 2147483647 },
  ])
    await assert.rejects(
      saveCpapUsage({ ...draft, ...invalid }, now, unused),
      QueryInputError,
    );

  const pg = new PGlite();
  const db = pg as unknown as Database;
  try {
    await pg.exec(
      await readFile(new URL("../db/002-cpap.sql", import.meta.url), "utf8"),
    );
    const added = await saveCpapUsage(draft, midnight, db);
    assert.deepEqual(added, { ...draft, version: 1 });
    const web = await saveCpap({ ...added, minutes: 180 }, db);
    for (const stale of [draft, added])
      await assert.rejects(saveCpapUsage(stale, now, db), QueryInputError);
    assert.deepEqual(await readCpap("2026-12", db), [web]);
    const zero = await saveCpapUsage({ ...web, minutes: 0 }, now, db);
    assert.deepEqual(zero, { date: draft.date, minutes: 0, version: 3 });
    await assert.rejects(saveCpap(web, db), { code: "STALE" });
    assert.deepEqual(await readCpap("2026-12", db), [zero]);
  } finally {
    await pg.close();
  }
});
