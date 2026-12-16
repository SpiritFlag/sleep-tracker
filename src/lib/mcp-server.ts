import type { AuthInfo } from "@modelcontextprotocol/server";
import { createMcpHandler } from "mcp-handler";
import { z } from "zod";
import { cpapEntrySchema } from "./cpap-api";
import {
  createSleepSession,
  saveCpapUsage,
  trashSleepSession,
} from "./mcp-mutations";
import {
  cpapMonth,
  QueryInputError,
  sleepSessions,
  sleepSummary,
} from "./mcp-queries";
import { DEFAULT_TIMEZONE } from "./sleep";
import type { Database } from "./store";

const oauth = { securitySchemes: [{ type: "oauth2", scopes: ["profile"] }] };
const readOnly = {
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  _meta: oauth,
};
const instant = z.iso.datetime({ offset: true });
const range = {
  from: z.iso
    .date()
    .optional()
    .describe("시작일 YYYY-MM-DD. 이 날짜만 지정하면 하루를 조회한다."),
  to: z.iso
    .date()
    .optional()
    .describe("종료일 YYYY-MM-DD 포함. 시작일을 생략하면 종료일까지 7일."),
};

export function createSleepMcpHandler(db?: Database, clock = Date.now) {
  async function run(
    auth: AuthInfo | undefined,
    operation: (now: number) => Promise<object>,
  ) {
    try {
      const userId = auth?.extra?.userId;
      if (!userId || userId !== process.env.OWNER_CLERK_USER_ID)
        throw new Error("Owner authentication required");
      const now = clock();
      const data = {
        timeZone: DEFAULT_TIMEZONE,
        asOf: new Date(now).toISOString(),
        ...(await operation(now)),
      };
      return {
        content: [{ type: "text" as const, text: JSON.stringify(data) }],
        structuredContent: data,
      };
    } catch (error) {
      const text =
        error instanceof QueryInputError
          ? error.message
          : "처리 결과를 확인하지 못했어요. 기록을 다시 조회해 주세요.";
      return { isError: true, content: [{ type: "text" as const, text }] };
    }
  }

  return createMcpHandler(
    (server) => {
      server.registerTool(
        "get_sleep_summary",
        {
          ...readOnly,
          title: "수면과 불면 요약",
          description:
            "각 기록의 현지 시작 시각이 정오 전이면 그날, 정오부터는 다음 날에 귀속한다. 완료된 기록의 귀속일별 수면·불면 시간과 기간 통계를 실제 경과 분으로 조회한다. 기본은 한국 시각의 현재 귀속일까지 7일, 최대 366일. 미기록일은 null이며 기록일 평균에서 제외된다. 불면만 기록한 날의 수면은 0분이다.",
          inputSchema: z.strictObject(range),
        },
        (args, ctx) =>
          run(ctx.http?.authInfo, (now) => sleepSummary(args, now, db)),
      );

      server.registerTool(
        "list_sleep_sessions",
        {
          ...readOnly,
          title: "실제 취침·기상 시각과 불면 기록",
          description:
            "기록별 현지 달력 날짜에 걸친 수면·불면을 최근 순으로 조회한다. 기본은 한국 시각의 오늘까지 7일, 최대 31일. timezone은 기록의 IANA 시간대, localStart·localEnd는 현지 시각, attributedDate는 현지 정오 기준 귀속일이다. 기존 start·end는 한국 시각이다. 진행 중이면 종료와 소요 시간은 null이다. 다음 50건은 같은 기간과 nextOffset으로 조회한다.",
          inputSchema: z.strictObject({
            ...range,
            offset: z
              .int()
              .nonnegative()
              .optional()
              .describe("직전 응답의 nextOffset. 처음에는 생략한다."),
          }),
        },
        (args, ctx) =>
          run(ctx.http?.authInfo, (now) => sleepSessions(args, now, db)),
      );

      server.registerTool(
        "create_sleep_session",
        {
          title: "수면·불면 기록 추가",
          description:
            "사용자가 요청한 수면 또는 불면 구간 한 건을 저장한다. 실제 현지 날짜와 시각을 입력한다. 해외에서는 timezone과 각 시각에 맞는 UTC 오프셋을 함께 지정한다. 예를 들어 Asia/Kuala_Lumpur에서 2026-12-14T23:00:00+08:00부터 2026-12-15T07:00:00+08:00까지다. 기존 구간과 겹치거나 미래 시각이면 저장하지 않는다.",
          inputSchema: z.strictObject({
            start: instant.describe(
              "시작 시각. UTC 오프셋 또는 Z가 있는 ISO 8601 형식. 예시 2026-12-15T23:00:00+09:00",
            ),
            end: instant
              .nullable()
              .describe(
                "종료 시각. 사용자가 진행 중 수면을 시작할 때만 null을 지정한다. 불면은 종료 시각이 필요하다.",
              ),
            timezone: z
              .string()
              .optional()
              .describe(
                "기록의 IANA 시간대. 생략 시 기존처럼 Z나 오프셋이 있는 절대 시각을 Asia/Seoul로 기록한다. 지정 시 시작·종료 각각의 현지 오프셋과 일치해야 한다. 서머타임 전환 시 두 오프셋이 다를 수 있다.",
              ),
            type: z
              .enum(["unspecified", "night", "nap", "insomnia"])
              .optional()
              .describe("미지정(기본), 밤잠, 낮잠, 불면 순서다."),
            note: z
              .string()
              .max(10_000)
              .optional()
              .describe("사용자가 기록을 요청한 메모. 생략하면 빈 값이다."),
          }),
          annotations: {
            readOnlyHint: false,
            destructiveHint: false,
            idempotentHint: false,
            openWorldHint: false,
          },
          _meta: oauth,
        },
        (args, ctx) =>
          run(ctx.http?.authInfo, (now) => createSleepSession(args, now, db)),
      );

      server.registerTool(
        "trash_sleep_session",
        {
          title: "수면·불면 기록 휴지통 이동",
          description:
            "사용자가 삭제를 요청한 기록 한 건을 복구 가능한 휴지통으로 옮긴다. list_sleep_sessions에서 확인한 대상의 id와 version을 사용한다. 대상이 모호하면 먼저 사용자에게 확인한다. 변경된 기록은 재조회해 확인한다.",
          inputSchema: z.strictObject({
            id: z.uuid().describe("선택한 수면 기록의 ID"),
            version: z
              .int()
              .positive()
              .max(2147483647)
              .describe("같은 기록을 조회한 시점의 버전"),
          }),
          annotations: {
            readOnlyHint: false,
            destructiveHint: true,
            idempotentHint: true,
            openWorldHint: false,
          },
          _meta: oauth,
        },
        (args, ctx) =>
          run(ctx.http?.authInfo, () => trashSleepSession(args, db)),
      );

      server.registerTool(
        "get_cpap_month",
        {
          ...readOnly,
          title: "월별 양압기 사용시간",
          description:
            "실제 사용 날짜별 양압기 기록과 월 통계를 분 단위로 조회한다. daily에서 미기록일은 0분, version 0이다. 이번 달 평균은 오늘까지 계산하고, 월말까지 남은 하루 필요시간은 내일부터 계산한다.",
          inputSchema: z.strictObject({
            month: z
              .string()
              .regex(/^\d{4}-(0[1-9]|1[0-2])$/)
              .optional()
              .describe("YYYY-MM. 생략하면 한국 시각 기준 이번 달."),
          }),
        },
        (args, ctx) =>
          run(ctx.http?.authInfo, (now) => cpapMonth(args, now, db)),
      );

      server.registerTool(
        "save_cpap_usage",
        {
          title: "양압기 하루 사용시간 저장·수정",
          description:
            "사용자가 요청한 날짜의 양압기 하루 총 사용시간을 저장한다. get_cpap_month에서 확인한 해당 날짜의 version을 사용한다. 기존 기록은 새 총 분으로 교체한다. 충돌하면 다시 조회하고 사용자 의도를 확인한 후 저장한다.",
          inputSchema: cpapEntrySchema,
          annotations: {
            readOnlyHint: false,
            destructiveHint: true,
            idempotentHint: true,
            openWorldHint: false,
          },
          _meta: oauth,
        },
        (args, ctx) =>
          run(ctx.http?.authInfo, (now) => saveCpapUsage(args, now, db)),
      );
    },
    {
      serverInfo: { name: "sleep-tracker", version: "1.3.0" },
      instructions:
        "소유자의 수면·불면과 양압기 사용시간을 조회한다. 수면 기록 추가·휴지통 이동과 양압기 사용시간 저장·수정은 사용자가 요청한 경우에만 실행한다. 실제 취침·기상 시각과 삭제 대상은 list_sleep_sessions로 확인한다. 삭제한 기록은 웹 휴지통에서 복구할 수 있다. 각 기록의 현지 정오부터 시작한 수면은 다음 날에 귀속한다. 해외 수면은 timezone에 IANA 시간대를 지정하고 각 시각의 UTC 오프셋을 붙인다. 현지 취침·기상 시각은 localStart와 localEnd로 확인한다. 수면 합계에서 불면과 진행 중인 기록은 제외한다. 미기록일을 잠을 안 잔 날로 해석하지 않는다. 양압기는 한국 시각의 실제 사용일별 총 분을 저장한다. 양압기 월 기준은 사용자가 정한 하루 120분이며 보험 적용 여부를 판정하지 않는다.",
      maxSubscriptions: 0,
    },
  );
}
