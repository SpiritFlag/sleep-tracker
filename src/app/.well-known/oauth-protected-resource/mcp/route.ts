import {
  generateProtectedResourceMetadata,
  metadataCorsOptionsRequestHandler,
} from "mcp-handler";
import { issuer, mcpConfig, mcpError, resource } from "@/lib/mcp-auth";

export const dynamic = "force-dynamic";
export const OPTIONS = metadataCorsOptionsRequestHandler();

export function GET() {
  if (!mcpConfig()) return mcpError("mcp_not_configured");
  const metadata = generateProtectedResourceMetadata({
    authServerUrls: [issuer],
    resourceUrl: resource.href,
    additionalMetadata: {
      resource_name: "Sleep Observatory",
      scopes_supported: ["profile", "offline_access"],
      bearer_methods_supported: ["header"],
    },
  });
  return Response.json(metadata, {
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Cache-Control": "no-store",
    },
  });
}
