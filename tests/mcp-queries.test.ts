import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import {
  cpapMonth,
  QueryInputError,
  sleepSessions,
  sleepSummary,
} from "../src/lib/mcp-queries";
import type { Database } from "../src/lib/store";

const now = Date.parse("2026-12-31T14:00:00+09:00");

test("invalid dates, excessive ranges, paging and future CPAP fail before querying", async () => {
  const db: Database = { query: async () => assert.fail("unexpected query") };
  for (const args of [
    { from: "2026-02-29" },
    { to: "not-a-date" },
    { from: "2026-11-02", to: "2026-11-01" },
    { from: "2026-01-01", to: "2027-01-02" },
  ])
    await assert.rejects(sleepSummary(args, now, db), QueryInputError);
  for (const args of [
    { from: "2026-01-01", to: "2026-02-01" },
    { offset: -1 },
    { offset: 1.5 },
  ])
    await assert.rejects(sleepSessions(args, now, db), QueryInputError);
  for (const month of ["2026-13", "2026-1", "2027-01"])
    await assert.rejects(cpapMonth({ month }, now, db), QueryInputError);
});

test("MCP reads bounded periods without notes, changes or trash", async (t) => {
  const pg = new PGlite();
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
    await pg.exec(`
      SET TIME ZONE 'Asia/Seoul';
      INSERT INTO sleep_sessions (id, started_at, ended_at, sleep_type, note, deleted_at) VALUES
        (gen_random_uuid(), '2026-12-27 23:00', '2026-12-28 00:00', 'night', '', NULL),
        (gen_random_uuid(), '2026-12-28 11:59', '2026-12-28 12:00', 'nap', '', NULL),
        (gen_random_uuid(), '2026-12-28 12:00', '2026-12-28 13:00', 'insomnia', '', NULL),
        (gen_random_uuid(), '2026-12-29 13:00', '2026-12-29 18:00', 'nap', 'trashed', now()),
        (gen_random_uuid(), '2026-12-30 22:00', '2026-12-31 06:00', 'night', 'private memo', NULL),
        (gen_random_uuid(), '2026-12-31 11:59', '2026-12-31 12:00', 'nap', '', NULL),
        (gen_random_uuid(), '2026-12-31 12:00', '2026-12-31 12:30', 'nap', '', NULL),
        (gen_random_uuid(), '2026-12-31 13:00', NULL, 'unspecified', '', NULL);
      INSERT INTO cpap_daily (usage_date, minutes) VALUES
        ('2026-11-30', 240), ('2026-12-01', 180), ('2026-12-03', 0), ('2026-12-04', 120);
      INSERT INTO sleep_sessions (id, started_at, ended_at, sleep_type)
        SELECT gen_random_uuid(), ts, ts + interval '1 minute', 'nap'
        FROM generate_series('2026-10-01 00:00'::timestamptz,
          '2026-10-01 00:50'::timestamptz, interval '1 minute') AS ts;
      SET TIME ZONE 'UTC';
    `);
    const db: Database = {
      async query(text, values) {
        assert.match(text, /^SELECT\s/i);
        assert.doesNotMatch(text, /\bnote\b|SELECT\s+\*/i);
        assert.ok(values?.length);
        return pg.query<Record<string, unknown>>(text, values);
      },
    };

    await t.test(
      "noon attribution, split sleep, missing days and insomnia",
      async () => {
        const result = await sleepSummary(
          { from: "2026-12-29", to: "2026-12-31" },
          now,
          db,
        );
        assert.deepEqual(result.daily, [
          { date: "2026-12-29", sleepMinutes: 0, insomniaMinutes: 60 },
          { date: "2026-12-30", sleepMinutes: null, insomniaMinutes: null },
          { date: "2026-12-31", sleepMinutes: 481, insomniaMinutes: 0 },
        ]);
        assert.equal(result.recordedDays, 2);
        assert.equal(result.sleepCount, 2);
        assert.equal(result.totalSleepMinutes, 481);
        assert.equal(result.totalInsomniaMinutes, 60);
        assert.equal(result.recordedAverageMinutes, 240.5);
        assert.equal(result.calendarAverageMinutes, 481 / 3);
        assert.equal(result.longestSessionMinutes, 480);
        assert.equal(result.longestDayMinutes, 481);
        const recent = await sleepSummary({}, now, db);
        assert.equal(recent.from, "2026-12-26");
        assert.equal(recent.to, "2027-01-01");
        assert.equal(recent.daily.at(-1)?.sleepMinutes, 30);
        const empty = await sleepSummary({ from: "2026-12-30" }, now, db);
        assert.equal(empty.calendarDays, 1);
        assert.equal(empty.recordedAverageMinutes, null);
        assert.equal(empty.longestSessionMinutes, null);
      },
    );

    await t.test(
      "actual KST days use overlap, preserve full times and identify open sessions",
      async () => {
        const result = await sleepSessions({ from: "2026-12-31" }, now, db);
        assert.equal(result.sessions.length, 4);
        const { id, ...session } = result.sessions.at(-1)!;
        assert.match(id, /^[0-9a-f-]{36}$/i);
        assert.deepEqual(session, {
          version: 1,
          start: "2026-12-30T22:00:00.000+09:00",
          end: "2026-12-31T06:00:00.000+09:00",
          timezone: "Asia/Seoul",
          localStart: "2026-12-30T22:00:00.000+09:00",
          localEnd: "2026-12-31T06:00:00.000+09:00",
          type: "night",
          attributedDate: "2026-12-31",
          durationMinutes: 480,
        });
        assert.equal(result.sessions[0].end, null);
        assert.equal(result.sessions[0].localEnd, null);
        assert.equal(result.sessions[0].durationMinutes, null);
        assert.equal(result.sessions[0].attributedDate, "2027-01-01");
        assert.equal(result.nextOffset, null);
        assert.doesNotMatch(JSON.stringify(result), /private memo|note/);
        assert.equal(
          (await sleepSessions({ from: "2026-12-28" }, now, db)).sessions
            .length,
          2,
        );
        assert.equal(
          (await sleepSessions({ from: "2027-01-01" }, now, db)).sessions
            .length,
          0,
        );
        const recent = await sleepSessions({}, now, db);
        assert.equal(recent.from, "2026-12-25");
        assert.equal(recent.to, "2026-12-31");
        assert.equal(recent.sessions.length, 7);
      },
    );

    await t.test(
      "to alone selects seven days and pagination continues after 50",
      async () => {
        const args = { to: "2026-10-01" };
        const first = await sleepSessions(args, now, db);
        assert.equal(first.from, "2026-09-25");
        assert.equal(first.sessions.length, 50);
        assert.equal(first.nextOffset, 50);
        const last = await sleepSessions(
          { ...args, offset: first.nextOffset },
          now,
          db,
        );
        assert.equal(last.sessions.length, 1);
        assert.equal(last.nextOffset, null);
        assert.equal(last.sessions[0].start, "2026-10-01T00:00:00.000+09:00");
      },
    );

    await t.test("a skipped local day has no interval to list", async () => {
      await pg.exec(`
        INSERT INTO sleep_sessions (id, started_at, ended_at, timezone)
        VALUES (gen_random_uuid(), '2011-12-29 23:30-10', '2011-12-31 00:30+14', 'Pacific/Apia')
      `);
      for (const day of ["29", "30", "31"]) {
        const result = await sleepSessions({ from: "2011-12-" + day }, now, db);
        assert.equal(result.sessions.length, day === "30" ? 0 : 1);
      }
    });

    await t.test("local dates cover extreme offsets and repeated hours", async () => {
      await pg.exec(`
        INSERT INTO sleep_sessions (id, started_at, ended_at, timezone, sleep_type) VALUES
          (gen_random_uuid(), '2026-01-01 12:00+14', '2026-01-01 13:00+14', 'Pacific/Kiritimati', 'night'),
          (gen_random_uuid(), '2026-01-02 11:30-11', '2026-01-02 12:00-11', 'Pacific/Pago_Pago', 'insomnia'),
          (gen_random_uuid(), '2026-01-02 12:00-11', '2026-01-02 13:45-11', 'Pacific/Pago_Pago', 'insomnia'),
          (gen_random_uuid(), '2026-11-01 01:45-04', '2026-11-01 01:15-05', 'America/New_York', 'nap'),
          (gen_random_uuid(), '2026-11-01 23:30-05', '2026-11-02 00:00-05', 'America/New_York', 'nap');
      `);
      const summary = await sleepSummary({ from: "2026-01-02" }, now, db);
      assert.deepEqual(summary.daily, [
        { date: "2026-01-02", sleepMinutes: 60, insomniaMinutes: 30 },
      ]);
      assert.equal(summary.totalInsomniaMinutes, 30);
      const day = await sleepSessions({ from: "2026-11-01" }, now, db);
      assert.equal(day.sessions.length, 2);
      assert.equal(day.sessions[0].start, "2026-11-02T13:30:00.000+09:00");
      assert.equal(day.sessions[0].attributedDate, "2026-11-02");
      assert.partialDeepStrictEqual(day.sessions[1], {
        timezone: "America/New_York",
        localStart: "2026-11-01T01:45:00.000-04:00",
        localEnd: "2026-11-01T01:15:00.000-05:00",
        attributedDate: "2026-11-01",
        durationMinutes: 30,
      });
      const nextDay = await sleepSessions({ from: "2026-11-02" }, now, db);
      assert.equal(nextDay.sessions.length, 0);
    });

    await t.test(
      "CPAP uses calendar days through today and counts absent days as zero",
      async () => {
        const result = await cpapMonth(
          {},
          Date.parse("2026-12-03T00:05:00+09:00"),
          db,
        );
        assert.equal(result.month, "2026-12");
        assert.equal(result.averageMinutes, 60);
        assert.equal(result.requiredMinutes, 3720);
        assert.equal(result.remainingDailyMinutes, 127);
        assert.deepEqual(result.daily, [
          { date: "2026-12-01", minutes: 180, version: 1 },
          { date: "2026-12-02", minutes: 0, version: 0 },
          { date: "2026-12-03", minutes: 0, version: 1 },
        ]);
        const past = await cpapMonth({ month: "2026-11" }, now, db);
        assert.equal(past.daily.length, 30);
        assert.equal(past.totalMinutes, 240);
        assert.equal(past.remainingDailyMinutes, null);
      },
    );
  } finally {
    await pg.close();
  }
});
