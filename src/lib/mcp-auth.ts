import type { AuthInfo } from "@modelcontextprotocol/server";
import { withMcpAuth } from "mcp-handler";
import { configuredOwner } from "./access";

export const issuer = "https://clerk.spiritflag.work";
export const resource = new URL("https://sleep-tracker.spiritflag.work/mcp");
const chatGpt = "https://chatgpt.com/oauth/client.json";
const metadataPath = "/.well-known/oauth-protected-resource/mcp";
const methods = "GET, HEAD, POST, DELETE, OPTIONS";

export function mcpConfig(
  env: Record<string, string | undefined> = process.env,
) {
  // This project has one owner and no separate Preview database or OAuth audience.
  const owner = configuredOwner(env);
  if (
    env.VERCEL !== "1" ||
    env.VERCEL_ENV !== "production" ||
    env.APP_URL !== resource.origin ||
    !env.DATABASE_URL ||
    !owner ||
    !/^user_[a-zA-Z0-9]+$/.test(owner)
  )
    return undefined;

  const ids = new Set(
    env.CLERK_OAUTH_ALLOWED_CLIENT_IDS?.split(",")
      .map((id) => id.trim())
      .filter(Boolean),
  );
  const muse = [...ids].find((id) => id !== chatGpt);
  if (ids.size !== 2 || !ids.has(chatGpt) || !muse || !/^[\w-]+$/.test(muse))
    return undefined;
  return { owner, ids };
}

type Verify = (
  bearer: string,
  audience: string,
) => Promise<{
  clientId: string;
  subject: string;
  scopes: string[];
  aud?: string[];
  expired: boolean;
  revoked: boolean;
  expiration: number | null;
}>;

export function mcpError(error: string, status = 503) {
  return Response.json(
    { error },
    {
      status,
      headers: { "Cache-Control": "private, no-store" },
    },
  );
}

export function withSleepAuth(
  handler: (request: Request) => Promise<Response>,
  verify: Verify,
) {
  return async (request: Request) => {
    const config = mcpConfig();
    if (!config) return mcpError("mcp_not_configured");
    const origin = request.headers.get("origin");
    if (
      origin !== null &&
      origin !== resource.origin &&
      origin !== "https://chatgpt.com"
    )
      return mcpError("origin_not_allowed", 403);

    async function authenticate(
      _: Request,
      bearer?: string,
    ): Promise<AuthInfo | undefined> {
      if (!bearer || !config) return undefined;
      try {
        const token = await verify(bearer, resource.href);
        if (
          token.subject !== config.owner ||
          !config.ids.has(token.clientId) ||
          !token.aud?.includes(resource.href) ||
          token.revoked ||
          token.expired ||
          token.expiration === null ||
          !Number.isFinite(token.expiration) ||
          token.expiration <= Date.now() / 1000
        )
          return undefined;
        return {
          token: bearer,
          clientId: token.clientId,
          scopes: token.scopes,
          resource,
          expiresAt: token.expiration,
          extra: { userId: token.subject },
        };
      } catch {
        return undefined;
      }
    }

    const response =
      request.method === "OPTIONS"
        ? new Response(null, {
            status: 204,
            headers: {
              Allow: methods,
              "Access-Control-Allow-Methods": methods,
              "Access-Control-Allow-Headers":
                "Authorization, Content-Type, Accept, MCP-Protocol-Version, MCP-Session-Id, Last-Event-ID",
            },
          })
        : await withMcpAuth(handler, authenticate, {
            required: true,
            requiredScopes: ["profile"],
            resourceMetadataPath: metadataPath,
            resourceUrl: resource.origin,
          })(request);

    response.headers.set("Cache-Control", "private, no-store");
    response.headers.append("Vary", "Origin");
    if (origin !== null) {
      response.headers.set("Access-Control-Allow-Origin", origin);
      response.headers.set(
        "Access-Control-Expose-Headers",
        "WWW-Authenticate, MCP-Session-Id, MCP-Protocol-Version",
      );
    }
    return response;
  };
}
