"use client";
import {
  addDays,
  attributedDate,
  dailyTotals,
  formatDuration,
  type Session,
} from "@/lib/sleep";
export default function Calendar({
  sessions,
  month,
  today,
  setMonth,
  selected,
  select,
}: {
  sessions: Session[];
  month: string;
  today: string;
  setMonth: (value: string) => void;
  selected: string;
  select: (day: string) => void;
}) {
  const first = `${month}-01`,
    weekday = new Date(`${first}T00:00:00Z`).getUTCDay();
  const next = new Date(`${first}T00:00:00Z`);
  next.setUTCMonth(next.getUTCMonth() + 1);
  const count = new Date(next.getTime() - 86400000).getUTCDate();
  const data = dailyTotals(sessions);
  function move(n: number) {
    const d = new Date(`${first}T00:00:00Z`);
    d.setUTCMonth(d.getUTCMonth() + n);
    setMonth(d.toISOString().slice(0, 7));
  }
  return (
    <>
      <div className="section-head">
        <div>
          <p className="eyebrow">MONTHLY ARCHIVE</p>
          <h2>
            {month.slice(0, 4)}년 {Number(month.slice(5))}월
          </h2>
        </div>
        <div className="inline-actions">
          <button
            className="button"
            onClick={() => move(-1)}
            aria-label="이전 달"
          >
            ←
          </button>
          <button
            className="button"
            onClick={() => setMonth(today.slice(0, 7))}
          >
            이번 달
          </button>
          <button
            className="button"
            onClick={() => move(1)}
            aria-label="다음 달"
          >
            →
          </button>
        </div>
      </div>
      <div className="calendar-grid">
        {["일", "월", "화", "수", "목", "금", "토"].map((d) => (
          <div key={d} className="weekday">
            {d}
          </div>
        ))}
        {Array.from({ length: weekday }, (_, i) => (
          <div key={`blank${i}`} className="calendar-blank" />
        ))}
        {Array.from({ length: count }, (_, i) => {
          const day = addDays(first, i),
            value = data.get(day);
          const running = sessions.some(
            (s) => !s.deletedAt && !s.end && attributedDate(s.start, s.timezone) === day,
          );
          return (
            <button
              key={day}
              onClick={() => select(day)}
              className={`calendar-day ${selected === day ? "selected" : ""} ${today === day ? "today" : ""}`}
              aria-label={`${day}: ${value ? `수면 ${formatDuration(value.sleep)}` : "완료 기록 없음"}${value?.insomnia ? `, 불면 ${formatDuration(value.insomnia)}` : ""}${running ? ", 진행 중 수면" : ""}`}
              aria-pressed={selected === day}
            >
              <span className="day-number">
                {i + 1}
                {today === day && <i />}
              </span>
              <strong>
                {value ? formatDuration(value.sleep) : "—"}
              </strong>
              {!!value?.insomnia && <small>불면</small>}
              {running && <small>진행 중</small>}
            </button>
          );
        })}
      </div>
      <p className="field-help">
        기록별 현지 귀속일에 수면시간을 합산해요. 날짜를 선택해 세션과 메모를
        확인하세요.
      </p>
    </>
  );
}
