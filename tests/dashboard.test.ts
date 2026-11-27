import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import Dashboard from "../src/app/ui/dashboard";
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
