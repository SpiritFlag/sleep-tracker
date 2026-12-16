import type { AuthInfo } from "@modelcontextprotocol/server";
import { createMcpHandler } from "mcp-handler";
import { z } from "zod";
import {
  cpapMonth,
  QueryInputError,
  sleepSessions,
  sleepSummary,
} from "./mcp-queries";
import type { Database } from "./store";

const readOnly = {
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  _meta: { securitySchemes: [{ type: "oauth2", scopes: ["profile"] }] },
};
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
    query: (now: number) => Promise<object>,
  ) {
    try {
      const userId = auth?.extra?.userId;
      if (!userId || userId !== process.env.OWNER_CLERK_USER_ID)
        throw new Error("Owner authentication required");
      const now = clock();
      const data = {
        timeZone: "Asia/Seoul",
        asOf: new Date(now).toISOString(),
        ...(await query(now)),
      };
      return {
        content: [{ type: "text" as const, text: JSON.stringify(data) }],
        structuredContent: data,
      };
    } catch (error) {
      const text =
        error instanceof QueryInputError
          ? error.message
          : "기록을 조회하지 못했어요. 잠시 후 다시 시도해 주세요.";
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
            "완료된 기록의 귀속일별 수면·불면 시간과 기간 통계를 분 단위로 조회한다. 기본은 현재 귀속일까지 7일, 최대 366일. 미기록일은 null이며 기록일 평균에서 제외된다. 불면만 기록한 날의 수면은 0분이다.",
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
            "한국 달력 날짜에 걸친 수면·불면 구간을 최근 순으로 조회한다. 기본은 오늘까지 7일, 최대 31일. 자정을 넘는 구간은 원래 시각을 유지하고 진행 중이면 종료와 소요 시간은 null이다. 다음 50건은 같은 기간과 nextOffset으로 조회한다.",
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
        "get_cpap_month",
        {
          ...readOnly,
          title: "월별 양압기 사용시간",
          description:
            "실제 사용 날짜별 양압기 기록과 월 통계를 분 단위로 조회한다. 미기록일은 0분이다. 이번 달 평균은 오늘까지 계산하고, 월말까지 남은 하루 필요시간은 내일부터 계산한다.",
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
    },
    {
      serverInfo: { name: "sleep-tracker", version: "1.0.0" },
      instructions:
        "소유자의 수면·불면과 양압기 사용시간을 조회한다. 한국 시각 정오부터 시작한 수면은 다음 날에 귀속한다. 수면 합계에서 불면과 진행 중인 기록은 제외한다. 미기록일을 잠을 안 잔 날로 해석하지 않는다. 실제 취침·기상 시각은 list_sleep_sessions로 확인한다. 양압기 월 기준은 사용자가 정한 하루 120분이며 보험 적용 여부를 판정하지 않는다.",
      maxSubscriptions: 0,
    },
  );
}
