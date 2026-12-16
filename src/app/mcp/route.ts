import { clerkClient } from "@clerk/nextjs/server";
import { withSleepAuth } from "@/lib/mcp-auth";
import { createSleepMcpHandler } from "@/lib/mcp-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const handle = withSleepAuth(
  createSleepMcpHandler(),
  async (bearer, audience) => {
    const clerk = await clerkClient();
    return clerk.idPOAuthAccessToken.verify(bearer, { audience });
  },
);

export { handle as GET, handle as POST, handle as DELETE, handle as OPTIONS };
