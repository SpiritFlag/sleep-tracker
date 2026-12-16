import test from "node:test";
import assert from "node:assert/strict";
import {
  addDays,
  attributedDate,
  dailyTotals,
  duration,
  dateKey,
  isTimeZone,
  localCandidates,
  localInput,
  localIso,
  overlaps,
  parseLocal,
  stats,
  type Session,
} from "../src/lib/sleep";
const at = (value: string) => parseLocal(value);
function sleep(
  start: string,
  end: string | null,
  extra: Partial<Session> = {},
): Session {
  return {
    id: crypto.randomUUID(),
    start: at(start),
    end: end ? at(end) : null,
    type: "unspecified",
    note: "",
    deletedAt: null,
    version: 1,
    ...extra,
  };
}
for (const [start, day] of [
  ["2026-10-30T02:00", "2026-10-30"],
  ["2026-10-30T11:00", "2026-10-30"],
  ["2026-10-30T11:59", "2026-10-30"],
  ["2026-10-30T12:00", "2026-10-31"],
  ["2026-10-30T15:00", "2026-10-31"],
  ["2026-10-30T23:00", "2026-10-31"],
  ["2026-10-31T03:00", "2026-10-31"],
  ["2026-12-31T12:00", "2027-01-01"],
  ["2028-02-28T12:00", "2028-02-29"],
  ["2028-02-29T12:00", "2028-03-01"],
])
  test(`${start} belongs to ${day} in KST`, () =>
    assert.equal(attributedDate(at(start)), day));
test("original times preserved and full duration belongs to start attribution", () => {
  const s = sleep("2026-10-30T11:00", "2026-10-31T14:00");
  assert.equal(duration(s), 27 * 3600000);
  assert.equal(dailyTotals([s]).get("2026-10-30")?.sleep, 27 * 3600000);
  assert.equal(dailyTotals([s]).size, 1);
});
test("split sleep totals and both averages use day totals, not session average", () => {
  const rows = [
    sleep("2026-10-29T23:00", "2026-10-30T05:00"),
    sleep("2026-10-30T06:00", "2026-10-30T08:00"),
  ];
  const s = stats(rows, "2026-10-24", "2026-10-30");
  assert.equal(s.recordedDays, 1);
  assert.equal(s.count, 2);
  assert.equal(s.recordedAverage, 8 * 3600000);
  assert.equal(s.calendarAverage, (8 * 3600000) / 7);
  assert.equal(s.longest, 6 * 3600000);
  assert.equal(s.longestDay, 8 * 3600000);
});
test("ongoing and trashed sessions never affect stats", () => {
  const rows = [
    sleep("2026-10-30T01:00", null),
    sleep("2026-10-30T03:00", "2026-10-30T08:00", {
      deletedAt: at("2026-10-30T10:00"),
    }),
  ];
  assert.equal(stats(rows, "2026-10-24", "2026-10-30").count, 0);
  assert.equal(stats(rows, "2026-10-24", "2026-10-30").recordedAverage, null);
});
test("insomnia keeps its attempted interval and recorded day but adds no sleep", () => {
  const hour = 3_600_000;
  const rows = [
    sleep("2026-10-29T23:00", "2026-10-30T01:00", { type: "insomnia" }),
    sleep("2026-10-30T01:00", "2026-10-30T02:00", { type: "night" }),
    sleep("2026-10-30T12:00", "2026-10-30T15:00", { type: "insomnia" }),
    sleep("2026-10-31T12:00", "2026-10-31T16:00", {
      type: "insomnia",
      deletedAt: at("2026-10-31T17:00"),
    }),
  ];
  assert.equal(duration(rows[0]), 2 * hour);
  const days = dailyTotals(rows);
  assert.deepEqual(days.get("2026-10-30"), { sleep: hour, insomnia: 2 * hour });
  assert.deepEqual(days.get("2026-10-31"), { sleep: 0, insomnia: 3 * hour });
  assert.equal(days.has("2026-11-01"), false);
  assert.deepEqual(stats(rows, "2026-10-30", "2026-11-01"), {
    sum: hour,
    count: 1,
    recordedDays: 2,
    calendarDays: 3,
    recordedAverage: hour / 2,
    calendarAverage: hour / 3,
    longest: hour,
    longestDay: hour,
  });
  assert.equal(stats(rows, "2026-10-31", "2026-10-31").recordedAverage, 0);
});
test("adjacent ranges allowed; overlaps and open intervals detected", () => {
  const a = sleep("2026-10-30T01:00", "2026-10-30T08:00");
  assert.equal(
    overlaps(a, sleep("2026-10-30T08:00", "2026-10-30T09:00")),
    false,
  );
  assert.equal(
    overlaps(a, sleep("2026-10-30T07:59", "2026-10-30T09:00")),
    true,
  );
  assert.equal(overlaps(a, sleep("2026-10-30T02:00", null)), true);
});
test("local input parsing rejects invalid calendar dates and round trips independent of host timezone", () => {
  assert.throws(() => at("2026-02-30T02:00"));
  assert.throws(() => at("bad"));
  assert.equal(localInput(at("2026-10-30T12:00")), "2026-10-30T12:00");
  assert.equal(addDays("2026-12-31", 1), "2027-01-01");
});

test("the same instant can belong to different days around local noon", () => {
  const zone = "Asia/Kuala_Lumpur";
  const start = "2026-12-31T03:59:59.999Z";
  assert.equal(localIso(start, zone), "2026-12-31T11:59:59.999+08:00");
  assert.equal(attributedDate(start, zone), "2026-12-31");
  assert.equal(attributedDate(start), "2027-01-01");
  assert.equal(attributedDate(Date.parse(start) + 1, zone), "2027-01-01");
  assert.equal(
    parseLocal("2026-12-31T23:00", zone),
    "2026-12-31T15:00:00.000Z",
  );
  assert.equal(dateKey("2026-12-31T15:00:00Z", zone), "2026-12-31");
  assert.equal(dateKey("2026-12-31T15:00:00Z"), "2027-01-01");
  const rows = [
    sleep("2026-12-31T12:30", "2026-12-31T13:00", { timezone: zone }),
    sleep("2026-12-31T13:00", "2026-12-31T13:45"),
    sleep("2026-12-31T13:45", "2026-12-31T14:45", {
      timezone: zone,
      type: "insomnia",
    }),
  ];
  assert.equal(stats(rows, "2026-12-31", "2026-12-31").sum, 30 * 60_000);
  assert.deepEqual(dailyTotals(rows).get("2027-01-01"), {
    sleep: 45 * 60_000,
    insomnia: 60 * 60_000,
  });
});

test("DST gaps are rejected and repeated minutes keep the actual elapsed time", () => {
  const zone = "America/New_York";
  assert.throws(() => parseLocal("2026-03-08T02:30", zone));
  assert.throws(() => parseLocal("2011-12-30T09:00", "Pacific/Apia"));
  const spring = {
    ...sleep("2026-03-08T01:30", "2026-03-08T03:30"),
    timezone: zone,
    start: parseLocal("2026-03-08T01:30", zone),
    end: parseLocal("2026-03-08T03:30", zone),
  };
  assert.equal(duration(spring), 3_600_000);
  const repeated = "2026-11-01T01:30";
  const times = localCandidates(repeated, zone);
  assert.deepEqual(times, [
    "2026-11-01T05:30:00.000Z",
    "2026-11-01T06:30:00.000Z",
  ]);
  const precise = "2026-11-01T06:30:50.123Z";
  assert.equal(parseLocal(repeated, zone, precise), precise);
  assert.equal(localIso(times[0], zone), "2026-11-01T01:30:00.000-04:00");
  assert.equal(localIso(times[1], zone), "2026-11-01T01:30:00.000-05:00");
  assert.equal(
    duration({ ...spring, start: times[0], end: times[1] }),
    3_600_000,
  );
});

test("IANA validation accepts named zones with fractional offsets and rejects fixed offset inputs", () => {
  for (const zone of [undefined, "", "KST", "+08:00", "UTC+8", "Asia/Unknown"])
    assert.equal(isTimeZone(zone), false);
  assert.equal(isTimeZone("UTC"), true);
  assert.equal(isTimeZone("America/Argentina/Buenos_Aires"), true);
  const start = parseLocal("2026-03-01T00:45", "Asia/Kathmandu");
  assert.equal(start, "2026-02-28T19:00:00.000Z");
  assert.equal(
    localIso(start, "Asia/Kathmandu"),
    "2026-03-01T00:45:00.000+05:45",
  );
});
