"use client";
import {
  addDays,
  DAY,
  dailyTotals,
  DEFAULT_TIMEZONE,
  formatDateTime,
  formatDuration,
  formatTime,
  localDaySegments,
  TYPES,
  type Session,
} from "@/lib/sleep";
export function Trend({
  sessions,
  from,
  to,
  select,
}: {
  sessions: Session[];
  from: string;
  to: string;
  select: (day: string) => void;
}) {
  const data = dailyTotals(sessions);
  const span = Math.max(
    1,
    Math.round((Date.parse(to) - Date.parse(from)) / DAY) + 1,
  );
  // Long archives are bucketed into at most 120 bars without changing statistics.
  const bucket = Math.max(1, Math.ceil(span / 120));
  const bars: {
    day: string;
    end: string;
    sleep: number;
    insomnia: number;
    recorded: number;
  }[] = [];
  for (let offset = 0; offset < span; offset += bucket) {
    const day = addDays(from, offset),
      end = addDays(from, Math.min(span - 1, offset + bucket - 1));
    let sleep = 0,
      insomnia = 0,
      recorded = 0;
    for (let n = offset; n < Math.min(span, offset + bucket); n++) {
      const v = data.get(addDays(from, n));
      if (v) {
        sleep += v.sleep;
        insomnia += v.insomnia;
        recorded++;
      }
    }
    bars.push({
      day,
      end,
      sleep: recorded ? sleep / recorded : 0,
      insomnia: recorded ? insomnia / recorded : 0,
      recorded,
    });
  }
  const peak = Math.max(0, ...bars.map((b) => b.sleep + b.insomnia));
  const maxHours = Math.max(12, Math.ceil(peak / 3600000 / 4) * 4);
  const height = (ms: number) => `${(ms / (maxHours * 3600000)) * 100}%`;
  return (
    <div>
      <div className="chart-layout">
        <div className="y-axis">
          {[maxHours, maxHours * 0.75, maxHours * 0.5, maxHours * 0.25, 0].map(
            (v) => (
              <span key={v}>{v}h</span>
            ),
          )}
        </div>
        <div className="trend-plot">
          <div className="chart-grid">
            {[0, 1, 2, 3, 4].map((v) => (
              <i key={v} />
            ))}
          </div>
          <div className="bars" style={{ gap: `min(8px, ${30 / bars.length}%)` }}>
            {bars.map((b) => {
              const period = bucket > 1 ? `${b.day} ~ ${b.end} · 기록일 평균` : b.day;
              const amount = b.recorded
                ? `수면 ${formatDuration(b.sleep)}${b.insomnia ? ` · 불면 ${formatDuration(b.insomnia)}` : ""}`
                : "기록 없음";
              return (
                <button
                  key={b.day}
                  className="bar-column"
                  onClick={() => select(b.day)}
                  aria-label={`${period}, ${amount}`}
                  title={`${period}\n${amount}`}
                >
                  {b.sleep > 0 && (
                    <span className="bar-fill" style={{ height: height(b.sleep) }} />
                  )}
                  {b.insomnia > 0 && (
                    <span className="bar-fill insomnia-hatch" style={{ height: height(b.insomnia) }} />
                  )}
                  {!b.recorded && <span className="bar-empty" />}
                </button>
              );
            })}
          </div>
        </div>
      </div>
      <div className="x-axis">
        <span>{from.replaceAll("-", ".")}</span>
        <span>{to.replaceAll("-", ".")}</span>
      </div>
      <p className="field-help chart-help">
        <i className="legend-dot" /> 실제 수면시간
        <i className="legend-dot insomnia-hatch" /> 불면 시간
        {bucket > 1 && ` · ${bucket}일 단위 기록일 평균`}
        <span>점은 기록 없는 날 · 막대를 누르면 기록 확인</span>
      </p>
    </div>
  );
}
type TimelineRow = {
  day: string;
  offset: string;
  shift: number;
  blocks: { session: Session; start: number; end: number }[];
};

function timelineRows(sessions: Session[], from: string, to: string, now: number) {
  // Use local clock positions on the 24-hour scale. A repeated hour gets
  // separate rows by UTC offset so both occurrences remain selectable.
  const first = Date.parse(from), last = Date.parse(to) + DAY;
  const rows = new Map<string, TimelineRow>();
  if (last - first <= 31 * DAY) {
    for (let i = first; i < last; i += DAY) {
      const day = new Date(i).toISOString().slice(0, 10);
      rows.set(day, { day, offset: "", shift: 0, blocks: [] });
    }
  }
  for (const session of sessions) {
    if (session.deletedAt) continue;
    for (const { day, offset, shift, start, end } of localDaySegments(session, from, to, now)) {
      const key = day + offset;
      rows.delete(day);
      if (!rows.has(key)) rows.set(key, { day, offset, shift, blocks: [] });
      rows.get(key)!.blocks.push({ session, start, end });
    }
  }
  return Array.from(rows.values()).sort((a, b) =>
    a.day.localeCompare(b.day) || b.shift - a.shift,
  );
}

export function Timeline({
  sessions,
  from,
  to,
  now,
  edit,
}: {
  sessions: Session[];
  from: string;
  to: string;
  now: number;
  edit: (session: Session) => void;
}) {
  const rows = timelineRows(sessions, from, to, now);
  return (
    <>
      <p className="muted small">
        현지 자정을 넘기거나 UTC 오프셋이 바뀌면 다음 행으로 이어져요.
      </p>
      <div className="timeline-scroll">
        <div className="timeline">
          <div className="timeline-head">
            <span>실제 날짜</span>
            <div>
              {[0, 6, 12, 18, 24].map((h) => (
                <span key={h}>{String(h).padStart(2, "0")}:00</span>
              ))}
            </div>
          </div>
          {rows.map((row) => (
            <div className="timeline-row" key={row.day + row.offset}>
              <span className="timeline-date">
                {row.day.slice(5).replace("-", "/")}
                {row.offset && <small>UTC{row.offset}</small>}
              </span>
              <div className="timeline-track">
                {[0, 25, 50, 75, 100].map((p) => (
                  <i key={p} style={{ left: `${p}%` }} />
                ))}
                {row.blocks.map(({ session: s, start, end }) => {
                  const label = `${TYPES[s.type]} · ${s.timezone ?? DEFAULT_TIMEZONE} · ${formatDateTime(s.start, s.timezone)} → ${s.end ? formatDateTime(s.end, s.timezone) : "진행 중"}`;
                  return (
                    <button
                      key={s.id}
                      className={`sleep-block ${s.type}${s.type === "insomnia" ? " insomnia-hatch" : ""}${s.end ? "" : " running-block"}`}
                      onClick={() => edit(s)}
                      style={{
                        left: `${(start / DAY) * 100}%`,
                        width: `${Math.max(0.2, ((end - start) / DAY) * 100)}%`,
                      }}
                      title={`${label}\n${s.note}`}
                      aria-label={`${label}, 기록 수정`}
                    >
                      <span>
                        {formatTime(s.start, s.timezone)}
                        {s.end ? ` — ${formatTime(s.end, s.timezone)}` : " · 진행 중"}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      </div>
      {!rows.length && (
        <div className="empty compact">이 기간에 수면 기록이 없어요.</div>
      )}
      <p className="field-help">
        <i className="legend-dot insomnia-hatch" /> 빗금은 잠들지 못한 구간이에요.{" "}
        타임라인의 날짜는 실제 날짜예요. 통계와 캘린더의 귀속일과 다를 수
        있어요.
      </p>
    </>
  );
}
