export const DAY = 86_400_000;
export const DEFAULT_TIMEZONE = "Asia/Seoul";
export const TYPES = {
  unspecified: "미지정",
  night: "밤잠",
  nap: "낮잠",
  insomnia: "불면",
} as const;
export type SleepType = keyof typeof TYPES;
export interface Session {
  id: string;
  start: string;
  timezone?: string;
  end: string | null;
  type: SleepType;
  note: string;
  deletedAt: string | null;
  version: number;
}
const formatters = new Map<string, Intl.DateTimeFormat>();

function zoneFormatter(timeZone: string) {
  const key = timeZone.toLowerCase();
  let formatter = formatters.get(key);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone,
      timeZoneName: "longOffset",
    });
    formatters.set(key, formatter);
  }
  return formatter;
}

export function isTimeZone(value: unknown): value is string {
  // Intl also accepts fixed offsets and abbreviations. Require a named zone.
  if (
    typeof value !== "string" ||
    value.length > 100 ||
    !/^(?:UTC|[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)+)$/.test(value)
  )
    return false;
  try {
    zoneFormatter(value);
    return true;
  } catch {
    return false;
  }
}

function zoneOffset(ms: number, timezone: string) {
  const offset = zoneFormatter(timezone)
    .formatToParts(ms)
    .find((part) => part.type === "timeZoneName")?.value;
  if (offset === "GMT") return { label: "+00:00", shift: 0 };
  const match = offset?.match(/^GMT([+-])(\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (!match) throw new RangeError("시간대 오프셋을 확인할 수 없어요.");
  const [name, sign, hours, minutes, seconds = "0"] = match;
  const shift = (+hours * 3600 + +minutes * 60 + +seconds) * 1000;
  return { label: name.slice(3), shift: sign === "-" ? -shift : shift };
}

export function offsetMinutes(
  time: string | number,
  timezone = DEFAULT_TIMEZONE,
) {
  return zoneOffset(new Date(time).getTime(), timezone).shift / 60_000;
}

export function localIso(time: string | number, timezone = DEFAULT_TIMEZONE) {
  const ms = new Date(time).getTime();
  const { shift, label } = zoneOffset(ms, timezone);
  return new Date(ms + shift).toISOString().slice(0, -1) + label;
}

export function localInput(
  time: string | number = Date.now(),
  timezone = DEFAULT_TIMEZONE,
) {
  return localIso(time, timezone).slice(0, 16);
}

// Round-trip the offsets on both sides of a clock change. A gap has no
// matching instant, while a repeated minute has two, in chronological order.
export function localCandidates(input: string, timezone = DEFAULT_TIMEZONE) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(input) || !isTimeZone(timezone))
    return [];
  const wall = Date.parse(`${input}:00Z`);
  if (
    !Number.isFinite(wall) ||
    new Date(wall).toISOString().slice(0, 16) !== input
  )
    return [];
  const offsets = new Set(
    [wall - DAY, wall, wall + DAY].map((t) => offsetMinutes(t, timezone)),
  );
  return [...offsets]
    .map((offset) => new Date(wall - offset * 60_000).toISOString())
    .filter((iso) => localInput(iso, timezone) === input)
    .sort();
}

export function parseLocal(
  input: string,
  timezone = DEFAULT_TIMEZONE,
  preferredInstant?: string,
) {
  if (!isTimeZone(timezone)) throw new Error("올바른 시간대를 선택해 주세요.");
  // Editing a note must not round a running session's start or change its offset.
  if (preferredInstant && localInput(preferredInstant, timezone) === input)
    return new Date(preferredInstant).toISOString();
  const [instant] = localCandidates(input, timezone);
  if (!instant)
    throw new Error("선택한 시간대에 존재하는 날짜와 시각을 입력해 주세요.");
  return instant;
}

export function dateKey(
  time: string | number = Date.now(),
  timezone = DEFAULT_TIMEZONE,
) {
  return localInput(time, timezone).slice(0, 10);
}
export function addDays(day: string, count: number) {
  return new Date(Date.parse(`${day}T00:00:00Z`) + count * DAY)
    .toISOString()
    .slice(0, 10);
}
export function attributedDate(
  start: string | number,
  timezone = DEFAULT_TIMEZONE,
) {
  const local = localInput(start, timezone);
  const day = local.slice(0, 10);
  return local.slice(11) >= "12:00" ? addDays(day, 1) : day;
}
export const duration = (s: Session) =>
  s.end ? Date.parse(s.end) - Date.parse(s.start) : 0;
export function formatDuration(ms: number | null) {
  if (ms === null) return "—";
  const minutes = Math.floor(Math.max(0, ms) / 60_000);
  if (ms > 0 && minutes === 0) return "1분 미만";
  return `${Math.floor(minutes / 60)}시간 ${minutes % 60}분`;
}
export function formatTime(time: string, timezone = DEFAULT_TIMEZONE) {
  return localInput(time, timezone).slice(11);
}
export function formatDateTime(time: string, timezone = DEFAULT_TIMEZONE) {
  const local = localInput(time, timezone);
  return `${local.slice(5, 10).replace("-", "/")} ${local.slice(11)}`;
}
// Split [start, end) at local midnight and at clock changes. The date range
// is only a window on the session, never a change to its stored duration.
export function* localDaySegments(
  session: Session,
  from: string,
  to: string,
  now: number,
) {
  const first = Date.parse(from),
    last = Date.parse(to) + DAY;
  const timezone = session.timezone ?? DEFAULT_TIMEZONE;
  // Allow a day's margin for UTC offsets on either side of the date line.
  let start = Math.max(Date.parse(session.start), first - DAY);
  const until = Math.min(
    session.end ? Date.parse(session.end) : now,
    last + DAY,
  );
  while (start < until) {
    const { shift, label } = zoneOffset(start, timezone);
    const midnight = Math.floor((start + shift) / DAY) * DAY;
    let end = Math.min(until, midnight + DAY - shift);
    // Find the actual transition, including non-hour DST changes.
    if (zoneOffset(end - 1, timezone).shift !== shift) {
      let low = start;
      while (end - low > 1) {
        const mid = Math.floor((low + end) / 2);
        if (zoneOffset(mid, timezone).shift === shift) low = mid;
        else end = mid;
      }
    }
    if (midnight >= first && midnight < last) {
      yield {
        day: new Date(midnight).toISOString().slice(0, 10),
        offset: label,
        shift,
        start: start + shift - midnight,
        end: end + shift - midnight,
      };
    }
    start = end;
  }
}

export function overlapsLocalDates(
  session: Session,
  from: string,
  to: string,
  now: number,
) {
  // A running session is already visible at the instant it starts.
  return !localDaySegments(session, from, to, now + 1).next().done;
}

export function dailyTotals(sessions: Session[]) {
  const days = new Map<string, { sleep: number; insomnia: number }>();
  for (const s of sessions) {
    if (!s.end || s.deletedAt) continue;
    const day = attributedDate(s.start, s.timezone);
    const total = days.get(day) ?? { sleep: 0, insomnia: 0 };
    if (s.type === "insomnia") total.insomnia += duration(s);
    else total.sleep += duration(s);
    days.set(day, total);
  }
  return days;
}
export function stats(sessions: Session[], from: string, to: string) {
  const rows = sessions.filter((s) => {
    if (s.deletedAt || !s.end) return false;
    const day = attributedDate(s.start, s.timezone);
    return day >= from && day <= to;
  });
  const sleepRows = rows.filter((s) => s.type !== "insomnia");
  const dayValues = Array.from(dailyTotals(rows).values(), (day) => day.sleep);
  const sum = dayValues.reduce((total, day) => total + day, 0);
  const calendarDays = Math.max(
    1,
    Math.round((Date.parse(to) - Date.parse(from)) / DAY) + 1,
  );
  return {
    sum,
    count: sleepRows.length,
    recordedDays: dayValues.length,
    calendarDays,
    recordedAverage: dayValues.length ? sum / dayValues.length : null,
    calendarAverage: sum / calendarDays,
    longest: sleepRows.reduce((v, s) => Math.max(v, duration(s)), 0),
    longestDay: Math.max(0, ...dayValues),
  };
}
export function overlaps(
  a: Pick<Session, "start" | "end">,
  b: Pick<Session, "start" | "end">,
) {
  return (
    Date.parse(a.start) < (b.end ? Date.parse(b.end) : Infinity) &&
    Date.parse(b.start) < (a.end ? Date.parse(a.end) : Infinity)
  );
}
