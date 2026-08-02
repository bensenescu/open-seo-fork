import { createMcpHandler } from "agents/mcp";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { MCP_SCOPE } from "@/lib/oauth-resource";
import { resolveCloudflareAccessContext } from "@/middleware/ensure-user/cloudflareAccess";
import { resolveLocalNoAuthContext } from "@/middleware/ensure-user/delegated";
import { resolveEveryAppGatewayContext } from "@/middleware/ensure-user/everyappGateway";
import {
  buildFirstPartyMcpAuthContext,
  createWorkersOAuthMcpProps,
  MCP_AUTH_CONTEXT_PROP,
  MCP_ROUTE,
  runWithMcpToolAuthContext,
  workersOAuthMcpPropsSchema,
} from "@/server/mcp/context";
import { responseForAppError } from "@/server/lib/http-errors";
import { getPublicOrigin } from "@/server/mcp/public-origin";
import { registerOpenSeoMcpTools } from "@/server/mcp/server";

function createOpenSeoMcpServer() {
  const server = new McpServer(
    {
      name: "OpenSEO MCP",
      title: "OpenSEO",
      version: "0.0.11",
      description:
        "SEO research tools for AI agents: keyword research and metrics, SERP and local SERP results, domain and backlink analysis, rank tracking, and Google Search Console performance.",
      websiteUrl: "https://openseo.so",
      icons: [
        {
          src: "https://openseo.so/android-chrome-512x512.png",
          mimeType: "image/png",
          sizes: ["512x512"],
        },
      ],
    },
    {
      instructions:
        "OpenSEO research tools use credits. Proceed with normal focused research, but ask the user for confirmation before planned batches over 2,000 credits.",
    },
  );
  registerOpenSeoMcpTools(server);

  return server;
}

export async function handleAuthenticatedOpenSeoMcpRequest(
  request: Request,
  props: unknown,
  env: unknown,
  ctx: ExecutionContext,
): Promise<Response> {
  const result = workersOAuthMcpPropsSchema.safeParse(props);
  const scopes = result.success
    ? result.data[MCP_AUTH_CONTEXT_PROP].scopes
    : [];

  if (!result.success || !scopes.includes(MCP_SCOPE)) {
    return new Response("MCP auth context required", { status: 403 });
  }

  return handleOpenSeoMcpRequest(request, result.data, env, ctx);
}

type SelfHostedMcpAuthMode =
  | "cloudflare_access"
  | "local_noauth"
  | "everyapp_gateway";

function resolveSelfHostedMcpContext(
  request: Request,
  authMode: SelfHostedMcpAuthMode,
) {
  if (authMode === "local_noauth") return resolveLocalNoAuthContext();
  if (authMode === "everyapp_gateway") {
    return resolveEveryAppGatewayContext(request.headers);
  }
  return resolveCloudflareAccessContext(request.headers);
}

export async function handleSelfHostedOpenSeoMcpRequest(
  request: Request,
  authMode: SelfHostedMcpAuthMode,
  env: unknown,
  ctx: ExecutionContext,
): Promise<Response> {
  // Self-hosted auth mirrors the app: local_noauth uses the local admin
  // workspace, cloudflare_access trusts Cloudflare's Access JWT, and
  // everyapp_gateway trusts the gateway's injected identity JWT (the gateway
  // OAuth-authenticates MCP clients itself and injects identity with
  // chan: "mcp"; a request that arrives without it gets a clean 401).
  // CORS/preflight still needs to reach the MCP transport before auth context
  // exists, so OPTIONS intentionally bypasses context creation.
  if (request.method === "OPTIONS") {
    return handleOpenSeoMcpRequest(request, undefined, env, ctx);
  }

  const baseUrl = getPublicOrigin(request);

  let context;
  try {
    context = await resolveSelfHostedMcpContext(request, authMode);
  } catch (error) {
    // Raw Worker route: nothing upstream maps thrown AppErrors to a status, so
    // an unauthenticated client would otherwise see a bare 500.
    return responseForAppError(error, "MCP authentication failed");
  }

  const props = createWorkersOAuthMcpProps(
    buildFirstPartyMcpAuthContext({
      userId: context.userId,
      userEmail: context.userEmail,
      organizationId: context.organizationId,
      baseUrl,
    }),
  );

  return handleOpenSeoMcpRequest(request, props, env, ctx);
}

function handleOpenSeoMcpRequest(
  request: Request,
  props: ReturnType<typeof createWorkersOAuthMcpProps> | undefined,
  env: unknown,
  ctx: ExecutionContext,
): Promise<Response> {
  // Decline the optional standalone GET SSE stream: this server is stateless
  // (POST returns JSON) and pushes no server-initiated messages, so the stream
  // does nothing but leak memory — each GET is held open by a keepalive and
  // pins a per-request McpServer (~5MB), so a few dozen concurrent clients OOM
  // the 128MB isolate. 405 is the spec's "no stream" response; returning it
  // before building the server means a GET allocates nothing.
  if (request.method === "GET") {
    return Promise.resolve(
      new Response("Method Not Allowed", {
        status: 405,
        headers: {
          Allow: "POST, DELETE, OPTIONS",
          "Access-Control-Allow-Origin": "*",
        },
      }),
    );
  }

  const server = createOpenSeoMcpServer();
  const handler = createMcpHandler(server, {
    route: MCP_ROUTE,
    enableJsonResponse: true,
    authContext: props ? { props } : undefined,
    corsOptions: {
      headers:
        "Authorization, Content-Type, Last-Event-ID, mcp-protocol-version, mcp-session-id",
      exposeHeaders: "mcp-protocol-version, mcp-session-id",
    },
  });

  if (!props) return handler(request, env, ctx);

  return runWithMcpToolAuthContext(props[MCP_AUTH_CONTEXT_PROP], () =>
    handler(request, env, ctx),
  );
}
