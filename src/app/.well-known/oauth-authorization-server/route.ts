import { metadataCorsOptionsRequestHandler } from "mcp-handler";
import { issuer, mcpConfig, mcpError } from "@/lib/mcp-auth";

export const dynamic = "force-dynamic";
export const OPTIONS = metadataCorsOptionsRequestHandler();

export async function GET() {
  if (!mcpConfig()) return mcpError("mcp_not_configured");
  try {
    const upstream = await fetch(
      issuer + "/.well-known/oauth-authorization-server",
      {
        cache: "no-store",
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (upstream.ok) {
      const metadata = await upstream.json();
      if (metadata.issuer === issuer)
        return Response.json(metadata, {
          headers: {
            "Access-Control-Allow-Origin": "*",
            "Cache-Control": "no-store",
          },
        });
    }
  } catch {
    // Avoid leaking network or provider errors.
  }
  return mcpError("oauth_metadata_unavailable");
}
