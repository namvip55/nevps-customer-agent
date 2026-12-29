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
function createServer(api: NeVpsApi) {
  const server = new McpServer({ name: "nevps-customer-agent", version: "0.1.0" });
  server.registerTool("list_vps", { description: "List only VPS owned by the customer token.", inputSchema: {} }, async () => textResult(await api.listVps()));
  server.registerTool("list_templates", { description: "List approved game and tool deployment templates.", inputSchema: {} }, async () => textResult(await api.listTemplates()));
  server.registerTool("upload_artifact", { description: "Upload a game or tool artifact. Base64 is accepted by the remote control plane.", inputSchema: { fileName: z.string().min(1).max(160), contentType: z.string().max(120).optional(), base64: z.string().min(1), vpsOrderId: z.string().uuid().optional() } }, async args => textResult(await api.uploadArtifact(args)));
  server.registerTool("plan_deploy", { description: "Create a confirmation-gated deployment plan.", inputSchema: { vpsOrderId: z.string().uuid(), templateSlug: z.string().min(1).max(80), artifactId: z.string().uuid(), idempotencyKey: z.string().min(8).max(64) } }, async args => textResult(await api.planDeploy(args)));
  server.registerTool("confirm_deploy", { description: "Confirm a plan after the customer reviewed the VPS, template and artifact.", inputSchema: { planId: z.string().uuid(), confirmationToken: z.string().min(16).max(256) } }, async args => textResult(await api.confirmDeploy(args)));
  server.registerTool("deployment_status", { description: "Read a durable deployment job status.", inputSchema: { jobId: z.string().uuid() } }, async ({ jobId }) => textResult(await api.status(jobId)));
  server.registerTool("deployment_logs", { description: "Read deployment logs for a durable job.", inputSchema: { jobId: z.string().uuid(), after: z.number().int().min(0).optional() } }, async ({ jobId, after }) => textResult(await api.logs(jobId, after)));
  server.registerTool("cancel_job", { description: "Cancel a queued or running deployment job.", inputSchema: { jobId: z.string().uuid() } }, async ({ jobId }) => textResult(await api.cancel(jobId)));
  server.registerTool("rollback_deploy", { description: "Request rollback for a completed deployment. The control plane may require a template rollback step.", inputSchema: { jobId: z.string().uuid() } }, async ({ jobId }) => textResult(await api.rollback(jobId)));
  return server;
}

app.all("/mcp", async c => {
  const token = tokenFrom(c.req.raw);
  if (!token) return c.json({ ok: false, error: "Missing bearer token" }, 401);
  const api = new NeVpsApi(c.env.NEVPS_API_BASE_URL, token);
  const server = createServer(api);
  const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true, maxRequestBodySize: 120 * 1024 * 1024 });
  await server.connect(transport);
  return transport.handleRequest(c.req.raw);
});

export default app;

