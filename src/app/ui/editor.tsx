"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  attributedDate,
  DEFAULT_TIMEZONE,
  formatDuration,
  isTimeZone,
  localCandidates,
  localInput,
  localIso,
  parseLocal,
  TYPES,
  type Session,
  type SleepType,
} from "@/lib/sleep";
import type { Mutation } from "@/lib/store";
export type EditorState = { session?: Session; finish?: boolean; day?: string };

export function TimezoneSelect({
  value,
  onChange,
  label,
}: {
  value: string;
  onChange: (zone: string) => void;
  label: string;
}) {
  // The server and browser may use different versions of the IANA database.
  const [zones, setZones] = useState<string[]>([]);
  useEffect(() => {
    const device = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const supported = Intl.supportedValuesOf?.("timeZone") ?? [];
    setZones(isTimeZone(device) ? [device, ...supported] : supported);
  }, []);
  const options = useMemo(() => {
    const names = new Set([
      DEFAULT_TIMEZONE,
      "Asia/Kuala_Lumpur",
      "UTC",
      ...zones,
      value,
    ]);
    return Array.from(names, (zone) => (
      <option key={zone} value={zone}>
        {zone}
      </option>
    ));
  }, [zones, value]);
  return (
    <label className="timezone">
      {label}
      <select value={value} onChange={(event) => onChange(event.target.value)}>
        {options}
      </select>
    </label>
  );
}

function RepeatedTime({
  value,
  timezone,
  label,
  instant,
  onChange,
}: {
  value: string;
  timezone: string;
  label: string;
  instant?: string;
  onChange: (instant: string) => void;
}) {
  const choices = localCandidates(value, timezone);
  if (choices.length < 2) return null;
  const selected = parseLocal(value, timezone, instant);
  return (
    <label>
      {label}이 두 번 있어요. UTC 오프셋을 선택해 주세요.
      <select
        value={localIso(selected, timezone).slice(23)}
        onChange={(event) => onChange(choices[event.target.selectedIndex])}
      >
        {choices.map((choice, index) => {
          const offset = localIso(choice, timezone).slice(23);
          return (
            <option key={choice} value={offset}>
              {index === 0 ? "첫 번째" : "두 번째"} · UTC{offset}
            </option>
          );
        })}
      </select>
    </label>
  );
}

function initialTimes(
  { session, finish, day }: EditorState,
  timezone: string,
  now: number,
) {
  const current = localInput(now, timezone);
  if (session) {
    return {
      start: localInput(session.start, timezone),
      end: session.end
        ? localInput(session.end, timezone)
        : finish
          ? current
          : "",
    };
  }
  if (!day)
    return { start: localInput(now - 8 * 3600000, timezone), end: current };

  const today = current.slice(0, 10);
  if (day > today && day === attributedDate(now, timezone)) {
    const noon = `${today}T12:00`;
    const hourAgo = localInput(now - 3600000, timezone);
    const start = hourAgo > noon ? hourAgo : noon;
    return { start, end: current > start ? current : "" };
  }
  return { start: `${day}T02:00`, end: `${day}T08:00` };
}

export default function Editor({
  state,
  defaultTimezone = DEFAULT_TIMEZONE,
  close,
  save,
}: {
  state: EditorState;
  defaultTimezone?: string;
  close: () => void;
  save: (input: Mutation) => Promise<boolean>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [id] = useState(() => state.session?.id ?? crypto.randomUUID());
  const [timezone, setTimezone] = useState(
    state.session
      ? (state.session.timezone ?? DEFAULT_TIMEZONE)
      : defaultTimezone,
  );
  const [openedAt] = useState(Date.now);
  const [times, setTimes] = useState(() =>
    initialTimes(state, timezone, openedAt),
  );
  // A suggested time can also be the second occurrence of a repeated hour.
  const suggestedEnd = Math.floor(openedAt / 60_000) * 60_000;
  const [startInstant, setStartInstant] = useState(
    () =>
      state.session?.start ??
      (state.day
        ? undefined
        : new Date(suggestedEnd - 8 * 3600000).toISOString()),
  );
  const [endInstant, setEndInstant] = useState(
    () =>
      state.session?.end ??
      new Date(state.finish ? openedAt : suggestedEnd).toISOString(),
  );
  const { start, end } = times;
  const [type, setType] = useState<SleepType>(
    state.session?.type ?? "unspecified",
  );
  const insomnia = type === "insomnia";
  const endRequired =
    insomnia || !state.session || !!state.finish || !!state.session.end;
  const [note, setNote] = useState(state.session?.note ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    const el = dialog.current;
    el?.showModal();
    return () => el?.close();
  }, []);
  let attributed = "—",
    elapsed: number | null = null;
  try {
    const parsed = parseLocal(start, timezone, startInstant);
    attributed = attributedDate(parsed, timezone);
    if (end)
      elapsed =
        Date.parse(parseLocal(end, timezone, endInstant)) - Date.parse(parsed);
  } catch {
    /* An incomplete field remains editable. */
  }
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError("");
    try {
      const fields = {
        id,
        start: parseLocal(start, timezone, startInstant),
        end: end ? parseLocal(end, timezone, endInstant) : null,
        timezone,
        type,
        note,
      };
      if (endRequired && !fields.end) {
        setError(
          insomnia
            ? "일어난 시각을 입력해 주세요."
            : "기상 시각을 입력해 주세요.",
        );
        return;
      }
      setBusy(true);
      const ok = await save(
        state.session
          ? { action: "update", version: state.session.version, ...fields }
          : { action: "create", ...fields },
      );
      if (ok) close();
    } catch (e) {
      setError(e instanceof Error ? e.message : "입력을 확인해 주세요.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <dialog
      ref={dialog}
      className="editor"
      onCancel={(e) => {
        if (busy) e.preventDefault();
        else close();
      }}
      aria-labelledby="editor-title"
    >
      <form onSubmit={submit}>
        <div className="section-head">
          <div>
            <p className="eyebrow">SLEEP SESSION</p>
            <h2 id="editor-title">
              {state.finish
                ? "수면 마무리"
                : state.session
                  ? "기록 수정"
                  : "수면 기록 추가"}
            </h2>
          </div>
          <button
            type="button"
            className="icon-button"
            onClick={close}
            disabled={busy}
            aria-label="닫기"
          >
            ×
          </button>
        </div>
        <p className="muted">
          {state.finish
            ? "시각을 확인하고, 잠들지 못했다면 기록 유형에서 불면을 선택해 주세요."
            : "기억나는 시간을 적어 주세요. 나중에 수정할 수 있어요."}
        </p>
        <TimezoneSelect
          label="기록 시간대"
          value={timezone}
          onChange={setTimezone}
        />
        <p className="field-help">
          시간대를 바꾸면 아래 시각을 선택한 지역의 현지 시각으로 저장해요.
        </p>
        <div className="form-grid">
          <label>
            {insomnia ? "잠을 청한 시각" : "취침 시각"}
            <input
              type="datetime-local"
              value={start}
              onChange={(e) => setTimes({ ...times, start: e.target.value })}
              required
            />
          </label>
          <label>
            {insomnia ? "일어난 시각" : "기상 시각"}
            <input
              type="datetime-local"
              value={end}
              onChange={(e) => setTimes({ ...times, end: e.target.value })}
              required={endRequired}
            />
          </label>
        </div>
        <RepeatedTime
          value={start}
          timezone={timezone}
          label="시작 시각"
          instant={startInstant}
          onChange={setStartInstant}
        />
        <RepeatedTime
          value={end}
          timezone={timezone}
          label="종료 시각"
          instant={endInstant}
          onChange={setEndInstant}
        />
        <div className="attribution">
          <span>
            귀속일 <strong>{attributed}</strong>
          </span>
          <span>
            {elapsed !== null && elapsed > 0
              ? `${insomnia ? "시도 시간 " : ""}${formatDuration(elapsed)}`
              : end
                ? "시간을 확인해 주세요"
                : endRequired
                  ? "종료 시각을 입력해 주세요"
                  : "진행 중"}
          </span>
        </div>
        <p className="field-help">
          현지 정오 12시부터 시작한 기록은 다음 날에 귀속해요.
        </p>
        <label>
          기록 유형 <span>선택 사항</span>
          <select
            value={type}
            onChange={(e) => setType(e.target.value as SleepType)}
          >
            {Object.entries(TYPES).map(([v, label]) => (
              <option key={v} value={v}>
                {label}
              </option>
            ))}
          </select>
        </label>
        {insomnia && (
          <p className="field-help">
            잠을 청했지만 잠들지 못하고 일어난 구간이에요. 수면시간 합계에서
            제외해요.
          </p>
        )}
        <label>
          메모 <span>선택 사항</span>
          <textarea
            rows={4}
            maxLength={10000}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="이날의 잠에 남겨두고 싶은 이야기"
          />
        </label>
        {error && (
          <p role="alert" className="form-error">
            {error}
          </p>
        )}
        <div className="form-actions">
          <button
            type="button"
            className="button"
            onClick={close}
            disabled={busy}
          >
            취소
          </button>
          <button className="button accent" disabled={busy}>
            {busy ? "저장 중…" : "기록 저장"}
          </button>
        </div>
      </form>
    </dialog>
  );
}
