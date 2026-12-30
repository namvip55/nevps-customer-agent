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

const READ_ONLY_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
};
const UPLOAD_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: true,
};
const PLAN_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
};
const DESTRUCTIVE_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: true,
  openWorldHint: true,
};

function createServer(api: NeVpsApi) {
  const server = new McpServer({ name: "nevps-customer-agent", version: "0.4.2" });
  server.registerTool("list_vps", { description: "List only VPS owned by the customer token (includes os_family and windows_agent ops_ready/agent_version).", inputSchema: {}, annotations: READ_ONLY_ANNOTATIONS }, async () => textResult(await api.listVps()));
  server.registerTool("list_templates", { description: "List approved game and tool deployment templates.", inputSchema: {}, annotations: READ_ONLY_ANNOTATIONS }, async () => textResult(await api.listTemplates()));
  server.registerTool("list_playbooks", { description: "List built-in 1-click diagnostic, optimization, network-fix, and environment-setup playbooks for Linux and Windows VPS.", inputSchema: { os: z.enum(["linux", "windows"]).optional() }, annotations: READ_ONLY_ANNOTATIONS }, async ({ os }) => textResult(await api.listPlaybooks(os)));
  server.registerTool("diagnose_vps", { description: "Queue a read-only diagnostic playbook (default 'full_diagnose') on a customer VPS without requiring confirmation. Supports net_diagnose, test_proxy, linux_list_vlans, linux_deep_net_diagnose, linux_check_ssh_and_firewall, win_check_changeip_shortcut. Poll deployment_status/deployment_logs to read results.", inputSchema: { vpsOrderId: z.string().uuid(), playbookId: z.string().min(1).max(80).optional(), params: z.record(z.string().max(500)).optional(), idempotencyKey: z.string().min(8).max(64).optional() }, annotations: READ_ONLY_ANNOTATIONS }, async args => textResult(await api.diagnoseVps(args)));
  server.registerTool("plan_playbook", { description: "Create a confirmation-gated plan to run a built-in optimization, fix, or 1-click setup playbook (e.g. win_setup_game_env, win_install_chrome, win_setup_autostart_task, win_optimize_ram, win_setup_pagefile, linux_setup_bot_env, linux_setup_pm2_service, linux_install_docker, linux_setup_docker_compose_stack, linux_setup_minecraft_paper, linux_fix_changip, fix_dns). Always summarize target VPS and playbook impact before calling confirm_deploy (or send approval_url in 'web' mode).", inputSchema: { vpsOrderId: z.string().uuid(), playbookId: z.string().min(1).max(80), params: z.record(z.string().max(500)).optional(), timeoutSec: z.number().int().min(10).max(300).optional(), idempotencyKey: z.string().min(8).max(64) }, annotations: PLAN_ANNOTATIONS }, async args => textResult(await api.planPlaybook(args)));
  server.registerTool("plan_exec", { description: "Create a confirmation-gated plan to execute a custom Bash (Linux) or PowerShell (Windows) command on the customer's own VPS. Batch multi-step non-interactive debug/setup commands into a single script to minimize approval roundtrips. Blocks prohibited mining/DDoS/port-scan tools on shared NAT infrastructure. Always show the exact command (and any risk warnings) and ask explicit user approval before calling confirm_deploy (or send approval_url in 'web' mode).", inputSchema: { vpsOrderId: z.string().uuid(), command: z.string().min(1).max(8000), timeoutSec: z.number().int().min(10).max(300).optional(), reason: z.string().max(300).optional(), idempotencyKey: z.string().min(8).max(64) }, annotations: PLAN_ANNOTATIONS }, async args => textResult(await api.planExec(args)));
  server.registerTool("vps_power_action", { description: "Create a confirmation-gated plan for a VPS power action (start, stop, reboot, shutdown) on the customer's own VPS. In 'chat' token mode, returns a 15-min one-time confirmation_token — summarize target VPS, power command, and warnings and ask explicit user confirmation BEFORE calling confirm_deploy(planId, confirmationToken). In 'web' token mode, omits confirmation_token and requires the user to approve at approval_url on https://nevps.cloud/customer-agent.", inputSchema: { vpsOrderId: z.string().uuid(), cmd: z.enum(["start", "stop", "reboot", "shutdown"]), idempotencyKey: z.string().min(8).max(64).optional() }, annotations: DESTRUCTIVE_ANNOTATIONS }, async args => textResult(await api.powerAction(args)));
  server.registerTool("upload_artifact", { description: "Upload a game or tool artifact up to 20MB via MCP base64 (auto-purged from R2 immediately after single-VPS deploy; 20m TTL when shared across multiple VPS). Omit vpsOrderId when reusing one artifact across multiple VPS (multi-VPS fleet deploys). For 20-80MB files, upload raw binary to POST /api/customer-agent/artifacts with header x-file-name. For >80MB files, download directly on the VPS from an external URL via plan_exec.", inputSchema: { fileName: z.string().min(1).max(160), contentType: z.string().max(120).optional(), base64: z.string().min(1), vpsOrderId: z.string().uuid().optional() }, annotations: UPLOAD_ANNOTATIONS }, async args => {
    const estimated = estimateBase64Bytes(args.base64);
    if (estimated > MAX_MCP_INLINE_BYTES) {
      return textResult({ ok: false, error: "File exceeds 20MB MCP inline base64 limit. Upload raw binary (up to 80MB) directly to POST /api/customer-agent/artifacts with header x-file-name or via https://nevps.cloud/vps." }, true);
    }
    return textResult(await api.uploadArtifact(args));
  });
  server.registerTool("plan_deploy", { description: "Create a confirmation-gated deployment plan. For multi-VPS fleet deploys, pass a unique idempotencyKey per target VPS and prefer validating 1 canary VPS before rolling out the rest. In 'chat' token mode, returns a 15-min one-time confirmation_token — summarize target VPS, file, and template and ask the user in chat BEFORE calling confirm_deploy. In 'web' token mode, omits confirmation_token and requires the user to approve at approval_url on https://nevps.cloud/customer-agent.", inputSchema: { vpsOrderId: z.string().uuid(), templateSlug: z.string().min(1).max(80), artifactId: z.string().uuid(), idempotencyKey: z.string().min(8).max(64) }, annotations: PLAN_ANNOTATIONS }, async args => textResult(await api.planDeploy(args)));
  server.registerTool("confirm_deploy", { description: "Confirm a pending deploy, rollback, playbook, exec, or VPS power plan. Always summarize the target VPS, action/command, and any risk warnings and obtain explicit user approval first. In 'chat' mode use the confirmation_token returned by the plan tool; in 'web' mode only call if the user explicitly gives a one-time code from https://nevps.cloud/customer-agent.", inputSchema: { planId: z.string().uuid(), confirmationToken: z.string().min(16).max(256) }, annotations: DESTRUCTIVE_ANNOTATIONS }, async args => textResult(await api.confirmDeploy(args)));
  server.registerTool("deployment_status", { description: "Read a durable deployment job status.", inputSchema: { jobId: z.string().uuid() }, annotations: READ_ONLY_ANNOTATIONS }, async ({ jobId }) => textResult(await api.status(jobId)));
  server.registerTool("deployment_logs", { description: "Read deployment logs for a durable job.", inputSchema: { jobId: z.string().uuid(), after: z.number().int().min(0).optional() }, annotations: READ_ONLY_ANNOTATIONS }, async ({ jobId, after }) => textResult(await api.logs(jobId, after)));
  server.registerTool("cancel_job", { description: "Cancel a queued, planned, rollback_planned, or running deployment job.", inputSchema: { jobId: z.string().uuid() }, annotations: DESTRUCTIVE_ANNOTATIONS }, async ({ jobId }) => textResult(await api.cancel(jobId)));
  server.registerTool("rollback_deploy", { description: "Create a rollback plan for a deployment. In 'chat' mode returns a 15-min one-time confirmation_token — ask the user in chat BEFORE calling confirm_deploy(planId: jobId, confirmationToken). In 'web' mode omits confirmation_token and requires the user to approve at approval_url on https://nevps.cloud/customer-agent.", inputSchema: { jobId: z.string().uuid() }, annotations: DESTRUCTIVE_ANNOTATIONS }, async ({ jobId }) => textResult(await api.rollback(jobId)));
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

