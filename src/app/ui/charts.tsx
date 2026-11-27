"use client";
import {
  addDays,
  DAY,
  dailyTotals,
  formatDateTime,
  formatDuration,
  formatTime,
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
  const peak = Math.max(0, ...bars.map((b) => Math.max(b.sleep, b.insomnia)));
  const maxHours = Math.max(
    12,
    Math.ceil(peak / 3600000 / 4) * 4,
  );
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
        <i className="legend-dot" /> 수면시간
        <i className="legend-dot insomnia-hatch" /> 불면 시도 시간
        {bucket > 1 && ` · ${bucket}일 단위 기록일 평균`}
        <span>점은 기록 없는 날 · 막대를 누르면 기록 확인</span>
      </p>
    </div>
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
  const first = Date.parse(`${from}T00:00:00+09:00`),
    last = Date.parse(`${to}T00:00:00+09:00`) + DAY;
  const rows: { day: string; start: number; sessions: Session[] }[] = [];
  const count = Math.round((last - first) / DAY);
  for (let i = 0; i < count; i++) {
    const start = first + i * DAY;
    const matches = sessions.filter(
      (s) =>
        !s.deletedAt &&
        Date.parse(s.start) < start + DAY &&
        (s.end ? Date.parse(s.end) : now) > start,
    );
    if (matches.length || count <= 31)
      rows.push({ day: addDays(from, i), start, sessions: matches });
  }
  return (
    <>
      <p className="muted small">
        한국 시간 기준으로 자정을 넘긴 구간은 다음 행으로 이어져요.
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
            <div className="timeline-row" key={row.day}>
              <span className="timeline-date">
                {row.day.slice(5).replace("-", "/")}
              </span>
              <div className="timeline-track">
                {[0, 25, 50, 75, 100].map((p) => (
                  <i key={p} style={{ left: `${p}%` }} />
                ))}
                {row.sessions.map((s) => {
                  const start = Math.max(row.start, Date.parse(s.start)),
                    end = Math.min(
                      row.start + DAY,
                      s.end ? Date.parse(s.end) : now,
                    );
                  return (
                    <button
                      key={s.id}
                      className={`sleep-block ${s.type}${s.type === "insomnia" ? " insomnia-hatch" : ""}${s.end ? "" : " running-block"}`}
                      onClick={() => edit(s)}
                      style={{
                        left: `${((start - row.start) / DAY) * 100}%`,
                        width: `${Math.max(0.2, ((end - start) / DAY) * 100)}%`,
                      }}
                      title={`${TYPES[s.type]} · ${formatDateTime(s.start)} → ${s.end ? formatDateTime(s.end) : "진행 중"}\n${s.note}`}
                      aria-label={`${TYPES[s.type]}, ${formatDateTime(s.start)}부터 ${s.end ? formatDateTime(s.end) : "진행 중"}, 기록 수정`}
                    >
                      <span>
                        {formatTime(s.start)}
                        {s.end ? ` — ${formatTime(s.end)}` : " · 진행 중"}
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
