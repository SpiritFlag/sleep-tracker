import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import Dashboard from "../src/app/ui/dashboard";
import Editor from "../src/app/ui/editor";
import { Timeline } from "../src/app/ui/charts";
import { parseLocal, type Session } from "../src/lib/sleep";

const night: Session = {
  id: "first",
  type: "night",
  start: parseLocal("2026-12-31T01:00"),
  end: parseLocal("2026-12-31T07:00"),
  note: "새벽 수면",
  deletedAt: null,
  version: 1,
};
const nap: Session = {
  ...night,
  id: "second",
  type: "nap",
  start: parseLocal("2026-12-31T12:00"),
  end: parseLocal("2026-12-31T12:30"),
  note: "점심 낮잠",
};

function dashboardText(clock: string, sessions: Session[]) {
  const html = renderToStaticMarkup(createElement(Dashboard, {
    initial: sessions,
    initialTime: Date.parse(parseLocal(clock)),
    account: null,
  }));
  return html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
}

test("dashboard adds tomorrow at KST noon and keeps today's sleep separate", () => {
  const before = dashboardText("2026-12-31T11:59", [night]);
  assert.match(before, /오늘 귀속 수면시간 12\/31 6시간 0분/);
  assert.doesNotMatch(before, /내일 귀속 수면시간/);
  assert.match(before, /2026\.12\.02 — 2026\.12\.31/);

  const noon = dashboardText("2026-12-31T12:00", [night]);
  assert.match(noon, /내일 귀속 수면시간 01\/01 —/);
  assert.match(noon, /2026\.12\.03 — 2027\.01\.01/);

  const afternoon = dashboardText("2026-12-31T12:30", [nap, night]);
  assert.match(afternoon, /오늘 귀속 수면시간 12\/31 6시간 0분/);
  assert.match(afternoon, /내일 귀속 수면시간 01\/01 0시간 30분/);
  assert.match(afternoon, /점심 낮잠/);
  assert.match(afternoon, /새벽 수면/);

  const midnight = dashboardText("2027-01-01T00:00", [nap, night]);
  assert.match(midnight, /오늘 귀속 수면시간 01\/01 0시간 30분/);
  assert.doesNotMatch(midnight, /내일 귀속 수면시간/);
});

test("an insomnia-only dashboard shows zero sleep and keeps the attempt visible", () => {
  const view = dashboardText("2026-12-31T12:30", [
    { ...nap, type: "insomnia", note: "잠들지 못함" },
  ]);
  assert.match(view, /내일 귀속 수면시간 01\/01 0시간 0분 불면만 기록한 날/);
  assert.match(view, /시도 시간 0시간 30분/);
  assert.match(view, /잠들지 못함/);
  assert.doesNotMatch(view, /아직 그려지지 않은 잠의 흐름/);
});

test("a Seoul dashboard keeps a Malaysian morning in the local date and time", () => {
  const local: Session = {
    ...night,
    start: "2026-12-31T03:30:00.000Z",
    end: "2026-12-31T04:30:00.000Z",
    timezone: "Asia/Kuala_Lumpur",
  };
  const text = dashboardText("2026-12-31T14:00", [local]);
  assert.match(text, /오늘 귀속 수면시간 12\/31 1시간 0분/);
  assert.match(text, /내일 귀속 수면시간 01\/01 —/);
  assert.match(text, /12\/31 11:30 → 12\/31 12:30 밤잠 Asia\/Kuala_Lumpur 2026-12-31 귀속/);
  const running = dashboardText("2026-12-31T14:00", [{ ...local, end: null }]);
  assert.match(running, /12\/31 11:30 시작 · Asia\/Kuala_Lumpur · 2026-12-31 귀속/);
});

const repeated: Session = {
  ...night,
  start: "2026-11-01T05:30:28.123Z",
  end: "2026-11-01T06:30:28.123Z",
  timezone: "America/New_York",
};

test("the editor opens both occurrences of a repeated hour with their original offsets", () => {
  const html = renderToStaticMarkup(createElement(Editor, {
    state: { session: repeated },
    close: () => {},
    save: async () => false,
  }));
  assert.match(html, /value="America\/New_York" selected/);
  assert.equal(html.match(/value="2026-11-01T01:30"/g)?.length, 2);
  assert.match(html, /value="-04:00" selected/);
  assert.match(html, /value="-05:00" selected/);
  assert.match(html, /1시간 0분/);
});

test("the default wake time keeps the current occurrence of a repeated hour", (t) => {
  t.mock.method(Date, "now", () => Date.parse("2026-11-01T06:30:28.123Z"));
  const html = renderToStaticMarkup(createElement(Editor, {
    state: {},
    defaultTimezone: "America/New_York",
    close: () => {},
    save: async () => false,
  }));
  assert.match(html, /value="-05:00" selected/);
  assert.match(html, /8시간 0분/);
});

function timeline(session: Session, from: string, to = from) {
  return renderToStaticMarkup(createElement(Timeline, {
    sessions: [session], from, to, now: Date.parse("2026-12-31T00:00:00Z"),
    edit: () => {},
  }));
}

test("timeline splits on local midnight and UTC offset changes", () => {
  const overnight: Session = {
    ...night,
    start: "2026-12-28T15:30:00Z",
    end: "2026-12-28T16:30:00Z",
    timezone: "Asia/Kuala_Lumpur",
  };
  const first = timeline(overnight, "2026-12-28");
  assert.match(first, /UTC\+08:00/);
  assert.match(first, /Asia\/Kuala_Lumpur · 12\/28 23:30 → 12\/29 00:30/);
  assert.equal(timeline(overnight, "2026-12-28", "2026-12-29").match(/sleep-block/g)?.length, 2);
  assert.doesNotMatch(timeline({ ...overnight, end: "2026-12-28T16:00:00Z" }, "2026-12-29"), /sleep-block/);
  const view = dashboardText("2026-11-01T17:00", [repeated]);
  assert.match(view, /America\/New_York · UTC-04:00 → UTC-05:00/);
  const fall = timeline(repeated, "2026-11-01");
  assert.match(fall, /UTC-04:00.*UTC-05:00/s);
  assert.equal(fall.match(/sleep-block/g)?.length, 2);
});
