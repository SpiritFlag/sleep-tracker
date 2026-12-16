import { ZodError } from "zod";
import { validateMutation } from "./api";
import type { CpapEntry } from "./cpap";
import { validateCpapEntry } from "./cpap-api";
import { saveCpap } from "./cpap-store";
import { QueryInputError } from "./mcp-queries";
import { dateKey, type SleepType } from "./sleep";
import { mutate, type Database, type Mutation } from "./store";

type NewSession = {
  start: string;
  end: string | null;
  type?: SleepType;
  note?: string;
};
type SessionRef = { id: string; version: number };
type SleepWrite =
  Extract<Mutation, { action: "create" }> | ({ action: "trash" } & SessionRef);

async function save(input: SleepWrite, db?: Database, now?: number) {
  let validated: Mutation;
  try {
    validated = validateMutation(input, now);
  } catch (error) {
    if (error instanceof Error && error.message === "insomnia-end-required")
      throw new QueryInputError("불면은 수면 시도를 마친 시각이 필요해요.");
    if (error instanceof Error && error.message === "invalid-time")
      throw new QueryInputError(
        "종료는 시작 이후여야 하고 미래 시각은 기록할 수 없어요.",
      );
    if (error instanceof ZodError)
      throw new QueryInputError(
        input.action === "trash"
          ? "목록에서 조회한 기록 ID와 버전을 확인해 주세요."
          : "시간대가 포함된 시작·종료 시각, 수면 유형과 메모를 확인해 주세요.",
      );
    throw error;
  }
  try {
    await mutate(validated, db);
  } catch (error) {
    const code = (error as { code?: string } | null)?.code;
    if (code === "23P01" || code === "23505")
      throw new QueryInputError(
        "기존 기록과 시간이 겹쳐요. 진행 중인 수면은 하나만 기록할 수 있어요.",
      );
    if (code === "STALE")
      throw new QueryInputError(
        "기록이 변경되었거나 이미 휴지통에 있어요. 목록을 다시 조회해 주세요.",
      );
    throw error;
  }
}

export async function createSleepSession(
  { start, end, type = "unspecified", note = "" }: NewSession,
  now: number,
  db?: Database,
) {
  const id = crypto.randomUUID();
  await save({ action: "create", id, start, end, type, note }, db, now);
  return { id, version: 1 };
}

export async function trashSleepSession(
  { id, version }: SessionRef,
  db?: Database,
) {
  await save({ action: "trash", id, version }, db);
  return { id, trashed: true };
}

export async function saveCpapUsage(
  input: CpapEntry,
  now: number,
  db?: Database,
) {
  const entry = validateCpapEntry(input, dateKey(now));
  if (!entry)
    throw new QueryInputError(
      "사용일과 버전을 확인해 주세요. 한국 시각으로 오늘까지 하루 0~1440분을 기록할 수 있어요.",
    );
  try {
    return await saveCpap(entry, db);
  } catch (error) {
    if ((error as { code?: string } | null)?.code === "STALE")
      throw new QueryInputError(
        "양압기 기록이 변경되어 저장하지 않았어요. get_cpap_month로 다시 조회하고 하루 총 사용시간을 확인해 주세요.",
      );
    throw error;
  }
}
