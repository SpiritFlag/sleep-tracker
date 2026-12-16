import {
  cpapStats,
  DAILY_REQUIRED_MINUTES,
  validDate,
  validMonth,
} from "./cpap";
import { readCpap } from "./cpap-store";
import {
  addDays,
  attributedDate,
  dailyTotals,
  dateKey,
  DEFAULT_TIMEZONE,
  duration,
  localIso,
  overlapsLocalDates,
  stats,
} from "./sleep";
import { database, session, type Database } from "./store";

export class QueryInputError extends Error {}

type Range = { from?: string; to?: string };

function dateRange(args: Range, defaultEnd: string, limit: number) {
  const to = args.to ?? args.from ?? defaultEnd;
  if (!validDate(to))
    throw new QueryInputError("날짜는 YYYY-MM-DD 형식으로 입력해 주세요.");
  const from = args.from ?? addDays(to, -6);
  if (!validDate(from) || from > to || addDays(from, limit) <= to)
    throw new QueryInputError(
      `시작일부터 종료일까지 최대 ${limit}일을 선택해 주세요.`,
    );
  return { from, to };
}

const minutes = (ms: number | null) => (ms === null ? null : ms / 60_000);

export async function sleepSummary(args: Range, now: number, db?: Database) {
  const { from, to } = dateRange(args, attributedDate(now), 366);
  // Cover all possible local noons, then use the same timezone rules as the web.
  const { rows } = await (db ?? database()).query(
    `SELECT id, started_at, ended_at, timezone, sleep_type, version
       FROM sleep_sessions
      WHERE deleted_at IS NULL AND ended_at IS NOT NULL
        AND started_at >= $1 AND started_at < $2`,
    [`${addDays(from, -1)}T12:00:00+14:00`, `${to}T12:00:00-12:00`],
  );
  const sessions = rows
    .map((row) => session({ ...row, note: "" }))
    .filter((s) => {
      const day = attributedDate(s.start, s.timezone);
      return day >= from && day <= to;
    });
  const summary = stats(sessions, from, to);
  const days = dailyTotals(sessions);
  const insomnia = Array.from(days.values()).reduce(
    (n, day) => n + day.insomnia,
    0,
  );
  return {
    from,
    to,
    recordedDays: summary.recordedDays,
    calendarDays: summary.calendarDays,
    sleepCount: summary.count,
    totalSleepMinutes: minutes(summary.sum),
    totalInsomniaMinutes: minutes(insomnia),
    recordedAverageMinutes: minutes(summary.recordedAverage),
    calendarAverageMinutes: minutes(summary.calendarAverage),
    longestSessionMinutes: summary.count ? minutes(summary.longest) : null,
    longestDayMinutes: summary.recordedDays
      ? minutes(summary.longestDay)
      : null,
    daily: Array.from({ length: summary.calendarDays }, (_, i) => {
      const date = addDays(from, i);
      const day = days.get(date);
      return {
        date,
        sleepMinutes: day ? minutes(day.sleep) : null,
        insomniaMinutes: day ? minutes(day.insomnia) : null,
      };
    }),
  };
}

const pageSize = 50;

export async function sleepSessions(
  args: Range & { offset?: number },
  now: number,
  db?: Database,
) {
  const { from, to } = dateRange(args, dateKey(now), 31);
  const offset = args.offset ?? 0;
  if (!Number.isSafeInteger(offset) || offset < 0)
    throw new QueryInputError("offset은 0 이상의 정수여야 합니다.");
  const { rows } = await (db ?? database()).query(
    `SELECT id, started_at, ended_at, timezone, sleep_type, version
       FROM sleep_sessions
      WHERE deleted_at IS NULL AND started_at < $2
        AND (ended_at > $1 OR (ended_at IS NULL AND $1 <= $3::timestamptz))
      ORDER BY started_at DESC, id`,
    [
      `${from}T00:00:00+14:00`,
      `${addDays(to, 1)}T00:00:00-12:00`,
      new Date(now).toISOString(),
    ],
  );
  // Match [start, end) in each record's calendar before paginating.
  const sessions = rows
    .map((row) => session({ ...row, note: "" }))
    .filter((s) => overlapsLocalDates(s, from, to, now));
  return {
    from,
    to,
    offset,
    nextOffset: sessions.length > offset + pageSize ? offset + pageSize : null,
    sessions: sessions.slice(offset, offset + pageSize).map((s) => ({
      id: s.id,
      version: s.version,
      start: localIso(s.start),
      end: s.end ? localIso(s.end) : null,
      timezone: s.timezone ?? DEFAULT_TIMEZONE,
      localStart: localIso(s.start, s.timezone),
      localEnd: s.end ? localIso(s.end, s.timezone) : null,
      type: s.type,
      attributedDate: attributedDate(s.start, s.timezone),
      durationMinutes: s.end ? minutes(duration(s)) : null,
    })),
  };
}

export async function cpapMonth(
  args: { month?: string },
  now: number,
  db?: Database,
) {
  const today = dateKey(now);
  const month = args.month ?? today.slice(0, 7);
  if (!validMonth(month) || month > today.slice(0, 7))
    throw new QueryInputError(
      "이번 달까지의 월을 YYYY-MM 형식으로 입력해 주세요.",
    );
  const entries = await readCpap(month, db);
  const usage = cpapStats(entries, month, today);
  const byDate = new Map(entries.map((entry) => [entry.date, entry]));
  return {
    month,
    days: usage.days,
    elapsedDays: usage.elapsedDays,
    usedDays: usage.usedDays,
    totalMinutes: usage.total,
    averageMinutes: usage.average,
    dailyRequiredMinutes: DAILY_REQUIRED_MINUTES,
    requiredMinutes: usage.required,
    requiredToDateMinutes: usage.requiredToDate,
    balanceToDateMinutes: usage.balanceToDate,
    shortfallMinutes: usage.shortfall,
    remainingDays: usage.remainingDays,
    remainingDailyMinutes: usage.remainingDaily,
    met: usage.met,
    daily: Array.from({ length: usage.elapsedDays }, (_, i) => {
      const date = addDays(usage.first, i);
      return byDate.get(date) ?? { date, minutes: 0, version: 0 };
    }),
  };
}
