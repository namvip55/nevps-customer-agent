import { Hono } from "hono";
import { cors } from "hono/cors";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";
import { NeVpsApi, safeJson } from "./client/api.js";

type Env = { NEVPS_API_BASE_URL: string; MCP_ALLOWED_ORIGIN?: string };
const app = new Hono<{ Bindings: Env }>();
app.use("*", async (c, next) => { await next(); });
app.use("/mcp", cors({ origin: (origin, c) => c.env.MCP_ALLOWED_ORIGIN || origin || "*", allowMethods: ["GET", "POST", "DELETE", "OPTIONS"], allowHeaders: ["Authorization", "Content-Type", "Mcp-Session-Id", "Mcp-Protocol-Version", "Last-Event-ID"], exposeHeaders: ["Mcp-Session-Id", "Mcp-Protocol-Version"] }));
app.get("/health", c => c.json({ ok: true, service: "nevps-customer-agent-mcp" }));

function tokenFrom(request: Request) {
  const value = request.headers.get("authorization") || "";
  return value.toLowerCase().startsWith("bearer ") ? value.slice(7).trim() : "";
}
function textResult(value: unknown, isError = false) {
  return { isError, content: [{ type: "text" as const, text: safeJson(value) }] };
}
function estimateBase64Bytes(value: string): number {
  const clean = value.replace(/^data:[^,]+,/, "").replace(/\s+/g, "");
  const padding = clean.endsWith("==") ? 2 : clean.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((clean.length * 3) / 4) - padding);
}
const MAX_MCP_INLINE_BYTES = 20 * 1024 * 1024;
const MAX_MCP_REQUEST_BODY_BYTES = 32 * 1024 * 1024;

function createServer(api: NeVpsApi) {
  const server = new McpServer({ name: "nevps-customer-agent", version: "0.2.0" });
  server.registerTool("list_vps", { description: "List only VPS owned by the customer token.", inputSchema: {} }, async () => textResult(await api.listVps()));
  server.registerTool("list_templates", { description: "List approved game and tool deployment templates.", inputSchema: {} }, async () => textResult(await api.listTemplates()));
  server.registerTool("upload_artifact", { description: "Upload a game or tool artifact up to 20MB via MCP base64. For larger files (up to 80MB), upload directly as raw binary to POST /api/customer-agent/artifacts with header x-file-name or via https://nevps.cloud/vps.", inputSchema: { fileName: z.string().min(1).max(160), contentType: z.string().max(120).optional(), base64: z.string().min(1), vpsOrderId: z.string().uuid().optional() } }, async args => {
    const estimated = estimateBase64Bytes(args.base64);
    if (estimated > MAX_MCP_INLINE_BYTES) {
      return textResult({ ok: false, error: "File exceeds 20MB MCP inline base64 limit. Upload raw binary (up to 80MB) directly to POST /api/customer-agent/artifacts with header x-file-name or via https://nevps.cloud/vps." }, true);
    }
    return textResult(await api.uploadArtifact(args));
  });
  server.registerTool("plan_deploy", { description: "Create a deployment plan awaiting human approval. Returns approval_url for the user to approve on https://nevps.cloud/customer-agent. The AI cannot self-confirm deployment.", inputSchema: { vpsOrderId: z.string().uuid(), templateSlug: z.string().min(1).max(80), artifactId: z.string().uuid(), idempotencyKey: z.string().min(8).max(64) } }, async args => textResult(await api.planDeploy(args)));
  server.registerTool("confirm_deploy", { description: "Confirm a pending deploy or rollback ONLY with a one-time code issued by the human user on https://nevps.cloud/customer-agent. Never call without explicit user approval and code.", inputSchema: { planId: z.string().uuid(), confirmationToken: z.string().min(16).max(256) } }, async args => textResult(await api.confirmDeploy(args)));
  server.registerTool("deployment_status", { description: "Read a durable deployment job status.", inputSchema: { jobId: z.string().uuid() } }, async ({ jobId }) => textResult(await api.status(jobId)));
  server.registerTool("deployment_logs", { description: "Read deployment logs for a durable job.", inputSchema: { jobId: z.string().uuid(), after: z.number().int().min(0).optional() } }, async ({ jobId, after }) => textResult(await api.logs(jobId, after)));
  server.registerTool("cancel_job", { description: "Cancel a queued, planned, rollback_planned, or running deployment job.", inputSchema: { jobId: z.string().uuid() } }, async ({ jobId }) => textResult(await api.cancel(jobId)));
  server.registerTool("rollback_deploy", { description: "Create a rollback plan awaiting human approval. Returns approval_url for the user to confirm rollback on https://nevps.cloud/customer-agent. The AI cannot self-approve rollback.", inputSchema: { jobId: z.string().uuid() } }, async ({ jobId }) => textResult(await api.rollback(jobId)));
  return server;
}

app.all("/mcp", async c => {
  const token = tokenFrom(c.req.raw);
  if (!token) return c.json({ ok: false, error: "Missing bearer token" }, 401);
  const api = new NeVpsApi(c.env.NEVPS_API_BASE_URL, token);
  const server = createServer(api);
  const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true, maxRequestBodySize: MAX_MCP_REQUEST_BODY_BYTES });
  await server.connect(transport);
  return transport.handleRequest(c.req.raw);
});

export default app;

