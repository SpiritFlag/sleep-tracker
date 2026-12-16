# Sleep Observatory — 시스템

## 구성

Next.js 16 App Router, React 19, TypeScript, 일반 CSS를 사용한다. 차트는 HTML/CSS로 직접 렌더링한다. Neon Postgres에 저장하며 `pg` 풀과 Vercel Fluid의 `attachDatabasePool`을 사용한다. Vercel 실행 지역은 Singapore (`sin1`), Node 24다.

소스 저장소: `SpiritFlag/sleep-tracker` (public). Vercel 프로젝트 `sleep-tracker`, SpiritFlag Universe 팀. 운영 주소는 https://sleep-tracker.spiritflag.work 이며 Cloudflare의 DNS 전용 CNAME으로 연결한다. Neon 전용 프로젝트 `dark-base-18573667` (Singapore). 기존 서비스의 데이터베이스는 사용하지 않는다.

## 저장과 API

`db/001-initial.sql`의 `sleep_sessions`가 실제 시작/종료 시각(`timestamptz`), 유형, 메모, 휴지통 이동 시각, 버전을 보존한다. 종료가 NULL이면 진행 중이다. `db/003-insomnia.sql`은 기존 유형을 유지하면서 종료 시각이 있는 `insomnia` 기록을 허용한다. 파생 귀속일을 저장하지 않으며 `src/lib/sleep.ts`에서 KST 기준으로 계산한다.

DB의 부분 exclusion constraint가 휴지통을 제외한 `tstzrange(started_at, ended_at, '[)')`의 겹침을 차단한다. 끝이 NULL이면 열린 구간이다. 부분 unique index도 진행 중 세션을 하나로 제한한다. 동시 저장·복구에도 적용되며 별도 확장이 필요 없다. 수정·휴지통·복구·영구 삭제는 버전으로 오래된 요청을 거부한다. 영구 삭제는 휴지통 안의 기록에만 가능하다.

`GET /api/sessions`는 전체 개인 세션을 반환한다. `POST`는 create/update/trash/restore/purge 동작을 검증한다. 인증을 먼저 확인하고 변경 요청은 APP_URL과 Origin이 일치해야 한다. JSON 크기와 메모 길이, 유효한 시각·종료 순서·미래 시각을 검증한다. 응답은 private/no-store이며 원본 DB 오류를 노출하지 않는다. 현재 개인 규모를 가정해 전체 기록을 불러오며 대규모 기록의 서버 페이지네이션은 구현하지 않았다.

## 양압기 기록

`db/002-cpap.sql`의 `cpap_daily`는 사용 날짜를 기본키로 하루 총 사용시간(정수 분, 0~1440)과 수정 버전을 저장한다. 수면 테이블·귀속일과 독립적이다. 같은 날짜의 수정은 기존 총 시간을 교체하며 오래된 버전의 덮어쓰기는 거부한다. 0시간을 저장해 잘못 입력한 시간을 바로잡을 수 있다.

`GET /api/cpap?month=YYYY-MM`은 한 달의 기록, `POST /api/cpap`는 `{date, minutes, version}`를 받는다. 신규 날짜는 version 0, 수정은 조회한 버전을 보낸다. 소유자 인증·Origin 검증·JSON 크기 제한을 적용하고 미래 날짜와 하루 24시간 초과를 거부한다. 응답은 private/no-store이며 에러에 DB 정보를 노출하지 않는다.

`src/lib/cpap.ts`가 월별 일수(윤년 포함), 총 분, 0시간인 날을 포함한 평균, 120분 × 월 일수, 부족시간을 계산한다. 현재 월 평균 분모에는 오늘을 포함한다. 남은 기간의 하루 필요시간은 내일부터 말일까지를 분모로 하여 분 단위 올림한다. 월 마지막 날에는 남은 일수로 나누지 않고 오늘 추가 사용 필요 여부를 표시한다. 충족 여부는 화면 표시용으로 버린 소수점이 아닌 원본 합계로 판정한다.

양압기 탭은 월 변경·명시적 새로고침 때 조회하고 저장 성공 응답으로 해당 날짜와 통계를 갱신한다. 기록 없는 날은 0시간이며 날짜 선택으로 기존 총 시간을 불러와 수정한다. 다른 탭에서 수정된 기록과 충돌하면 재조회를 안내한다. 수면 기록의 휴지통과 별개이며 사용시간 초기화는 해당 날짜를 0시간으로 저장한다.

마이그레이션 실행기는 `db/`의 번호가 붙은 SQL을 순서대로 트랜잭션 안에서 실행한다. 스키마 파일은 재실행 가능하다. 양압기 스키마는 별도 개발 브랜치에서 먼저 검증하며 운영 반영은 추가 테이블 생성뿐이다. 화면 저장→수정→재조회는 개발 브랜치에서, 실제 운영 DB API 검증은 롤백되는 트랜잭션으로 수행한다.

## 인증

기존 Universe Clerk 인스턴스를 사용한다. `src/proxy.ts`가 APP_URL을 authorized party로 제한하고 페이지와 API가 검증된 세션의 사용자 ID를 OWNER_CLERK_USER_ID와 비교한다. 비로그인/다른 사용자/설정 실패는 각각 401/403/503으로 처리하며 DB를 읽지 않는다. 개발환경에도 인증 우회가 없다. production은 live Clerk 키를 요구한다.

필수 환경변수: DATABASE_URL (pooled), NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY, CLERK_SECRET_KEY, OWNER_CLERK_USER_ID, APP_URL. 마이그레이션에는 DATABASE_URL_DIRECT를 추가한다. 값은 로컬 `.env.local`과 Vercel 환경변수로 관리하고 Git에는 저장하지 않는다. Preview에 운영 DB/인증 변수를 자동 공유하지 않는다.

## ChatGPT와 Muse용 MCP

ChatGPT와 Muse의 OAuth 연결 주소는 `https://sleep-tracker.spiritflag.work/mcp`다. 공개 리소스 정보는 `/.well-known/oauth-protected-resource/mcp`와 `/.well-known/oauth-protected-resource`에 있다. `/.well-known/oauth-authorization-server`는 공통 Clerk 발급자 `https://clerk.spiritflag.work`의 공개 설정을 확인해 전달한다.

Vercel Production에서 기존 앱 환경변수와 `CLERK_OAUTH_ALLOWED_CLIENT_IDS`를 사용한다. 이 값은 DayBook과 같은 ChatGPT 공개 클라이언트 URL(`https://chatgpt.com/oauth/client.json`)과 Muse의 Clerk Client ID를 쉼표로 구분한 목록이다. 공백과 중복을 제거한 뒤 두 ID가 필요하다. 운영 도메인과 다른 `APP_URL`, 누락된 설정, Preview 및 로컬 환경에서는 MCP 요청에 503을 반환한다. 웹 로그인과 기록 API에는 이 변수가 필요 없다.

`/mcp`는 웹 세션 쿠키를 사용하지 않는다. Clerk가 검증한 OAuth Bearer 토큰에 대해 운영 MCP 주소와 일치하는 대상, 앱 ID, 만료·취소 상태, `profile` 권한을 확인한다. `offline_access`는 갱신을 위해 안내한다. DB에는 사용자별 구분이 없으므로 토큰의 사용자 ID가 `OWNER_CLERK_USER_ID`와 일치해야 한다. 요청 인자로 소유자를 지정할 수 없다. Origin이 있으면 서비스 자체와 `https://chatgpt.com`만 허용한다.

| 도구 | 동작과 범위 |
| --- | --- |
| `get_sleep_summary` | 정오 기준 귀속일별 수면·불면 시간과 기록일·전체일 평균을 분 단위로 제공한다. 기본은 현재 귀속일까지 7일, 최대 366일이다. 미기록일은 일별 값이 null이고 불면만 있는 날의 수면은 0분이다. |
| `list_sleep_sessions` | 실제 KST 날짜에 걸친 구간의 시작·종료, 유형, 귀속일, 지속 시간을 최근 순으로 제공한다. 기본은 오늘까지 7일, 최대 31일이다. 진행 중이면 종료와 지속 시간은 null이다. 50건씩 반환하며 다음 페이지는 `nextOffset`을 `offset`으로 전달한다. |
| `create_sleep_session` | 실제 `start`와 `end`를 UTC 오프셋 또는 Z가 있는 ISO 8601 시각으로 받는다. 진행 중인 수면은 `end`를 명시적으로 null로 지정한다. `type`은 미지정이 기본이며 메모 `note`는 선택 사항이다. 생성한 ID와 버전을 반환한다. |
| `trash_sleep_session` | 목록에서 확인한 `id`와 `version`으로 한 건을 휴지통에 옮긴다. 오래된 버전이나 이미 이동한 기록은 거부한다. |
| `get_cpap_month` | `month`(YYYY-MM, 기본 이번 달)의 일별 사용시간과 버전, 월 합계·평균과 월말까지의 부족시간을 제공한다. 미기록일은 0분에 버전 0이며, 0분을 저장한 날은 양수 버전을 갖는다. 미래 월은 조회할 수 없다. |
| `save_cpap_usage` | 실제 사용일 `date`, 하루 총 분 `minutes`(0~1440), 해당 날짜의 `version`을 받는다. 버전 0은 신규 저장, 양수는 버전이 일치할 때만 하루 합계 교체다. 저장한 날짜·총 분·새 버전을 반환한다. |

수면 조회 도구의 `from`과 `to`는 양끝을 포함하는 YYYY-MM-DD 형식이다. `from`만 주면 하루, `to`만 주면 그날까지 7일을 조회한다. 조회 SQL은 기간을 제한하며 메모와 휴지통 기록을 읽지 않는다. 응답은 캐시하지 않는다.

수면과 양압기 기록은 웹의 입력 검증과 저장 로직을 공유한다. 겹치는 수면 구간, 미래 시각, 종료 시각이 없는 불면은 거부한다. 휴지통 이동은 `deleted_at`을 설정하고 버전을 올리며 원본을 보존한다. 수면 기록 수정·진행 중 수면 종료·복구·영구 삭제는 웹에서만 가능하다.

양압기 저장은 한국 시각의 오늘까지 가능하다. 다른 곳에서 먼저 저장하면 변경을 거부하고 월별 기록을 다시 조회하도록 안내한다. 테스트에서는 공식 MCP 클라이언트와 모의 인증으로 두 앱의 호출과 권한 거부를 확인하고 PGlite에서 수면 기록 보존, 양압기 저장·수정·재조회, 웹과 MCP 사이의 버전 충돌을 검증한다.

## 화면과 집계

서버에서 인증 후 초기 기록을 읽는다. 클라이언트가 60초마다, 탭으로 돌아올 때, 저장 후 다시 읽는다. 조회 실패 시 기존 기록을 유지하고 오류를 표시한다. 진행 중 경과시간은 10초마다 갱신하며 브라우저를 닫아도 DB 기록은 남는다. 미완료·휴지통은 모든 통계에서 제외한다.

대시보드·타임라인·캘린더·휴지통은 같은 상단 요약을 표시한다. KST 정오부터 오늘·내일 귀속 합계를 함께 표시하며, 상단 7·30일 평균의 마지막 날은 현재 시각의 귀속일이다. 대시보드의 최근 7·30·90일 조회도 같은 귀속일에 끝나며 타임라인의 최근 기간은 실제 날짜를 따른다. 직접 선택한 기간은 입력한 날짜를 따른다.

`dailyTotals`는 귀속일별 수면과 불면 시간을 따로 합산한다. `stats`의 수면 횟수와 최장 수면은 실제 수면만 대상으로 한다. 불면만 기록한 귀속일은 수면 합계가 0인 기록일로 평균에 포함된다. 추세 그래프는 한 막대에 실제 수면을 아래, 불면을 위에 쌓는다. 세로축 범위는 두 시간을 더한 높이를 기준으로 정한다. 불면은 추세 그래프와 타임라인 모두 빗금으로 나타내고, 기록 없는 날은 추세 그래프에 점으로 표시한다. 장기간 그래프는 최대 120개 막대로 묶어 기록일 평균을 표시하지만 전체 통계는 원본으로 계산한다. 타임라인은 실제 자정 기준 행에 연속 구간을 시각적으로 나눠 그리며 원본 세션을 수정하지 않는다. 31일보다 긴 타임라인은 기록이 있는 날짜만 표시한다.

## 개발

`npm ci`, `npm run typecheck`, `npm test`, `npm run build`를 사용한다. Vercel 프로젝트 연결과 환경변수 준비 후 `npm run db:migrate`로 스키마를 적용한다. `npm run dev`는 `http://127.0.0.1:3001`에 바인딩한다. 로컬 Clerk 사용 시 APP_URL도 그 origin으로 설정하고 해당 origin을 Clerk에서 허용해야 한다.

테스트는 한국 시간 정오 경계·분할 수면·집계, 인증·출처·입력 검증, PGlite의 실제 Postgres 제약과 수정/휴지통/복구를 검증한다. 실제 Neon DB에서도 합성 기록의 저장·조회·수정·휴지통·복구를 트랜잭션 안에서 확인하고 롤백했다. 데스크톱·375px 모바일 화면은 운영 DB와 분리한 임시 가상 기록으로 확인했으며 임시 화면은 소스에서 제거했다. 새로운 대화형 로그인 및 실제 수면의 장시간 시작→재접속→종료는 별도 사용 검증이 필요하다.
