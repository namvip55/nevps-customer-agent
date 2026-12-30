import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const read = file => fs.readFileSync(new URL(`../${file}`, import.meta.url), "utf8");

test("MCP defines 14 tools with proper annotations (v0.4.2) and 20MB inline / 32MB request limits", () => {
  const worker = read("src/worker.ts");
  for (const tool of ["list_vps", "list_templates", "list_playbooks", "diagnose_vps", "plan_playbook", "plan_exec", "vps_power_action", "upload_artifact", "plan_deploy", "confirm_deploy", "deployment_status", "deployment_logs", "cancel_job", "rollback_deploy"]) {
    assert.match(worker, new RegExp(`registerTool\\(\\"${tool}\\"`));
  }
  assert.match(worker, /Missing bearer token/);
  assert.match(worker, /MAX_MCP_INLINE_BYTES = 20 \* 1024 \* 1024/);
  assert.match(worker, /MAX_MCP_REQUEST_BODY_BYTES = 32 \* 1024 \* 1024/);
  assert.match(worker, /const READ_ONLY_ANNOTATIONS = \{[\s\S]*readOnlyHint: true/);
  assert.match(worker, /const DESTRUCTIVE_ANNOTATIONS = \{[\s\S]*destructiveHint: true/);
  assert.match(worker, /registerTool\("confirm_deploy"[\s\S]*annotations: DESTRUCTIVE_ANNOTATIONS/);
  assert.match(worker, /registerTool\("rollback_deploy"[\s\S]*annotations: DESTRUCTIVE_ANNOTATIONS/);
  assert.match(worker, /registerTool\("cancel_job"[\s\S]*annotations: DESTRUCTIVE_ANNOTATIONS/);
  assert.match(worker, /registerTool\("vps_power_action"[\s\S]*annotations: DESTRUCTIVE_ANNOTATIONS/);
  assert.match(worker, /registerTool\("list_vps"[\s\S]*annotations: READ_ONLY_ANNOTATIONS/);
  assert.match(worker, /registerTool\("list_playbooks"[\s\S]*annotations: READ_ONLY_ANNOTATIONS/);
  assert.match(worker, /registerTool\("diagnose_vps"[\s\S]*annotations: READ_ONLY_ANNOTATIONS/);
  assert.match(worker, /registerTool\("plan_playbook"[\s\S]*annotations: PLAN_ANNOTATIONS/);
  assert.match(worker, /registerTool\("plan_exec"[\s\S]*annotations: PLAN_ANNOTATIONS/);
});

test("API client keeps authentication on every request and allowlists only confirmation_token", () => {
  const api = read("src/client/api.ts");
  assert.match(api, /headers\.set\("Authorization", `Bearer \$\{this\.token\}`\)/);
  assert.match(api, /SAFE_NONCE_KEYS = new Set\(\["confirmation_token"\]\)/);
});

test("safeJson preserves confirmation_token for chat mode while redacting all secrets", async () => {
  const { safeJson } = await import("../src/client/api.ts");
  const serialized = safeJson({
    ok: true,
    plan: {
      id: "00000000-0000-0000-0000-000000000001",
      confirmation_token: "confirm_nonce_1234567890",
    },
    token: "nevps_ct_secret",
    access_token: "acc_secret",
    refresh_token: "ref_secret",
    password: "pw",
    password_value: "pw_val",
    secret: "sec",
    authorization: "Bearer xyz",
    private_key: "-----BEGIN PRIVATE KEY-----",
    api_key: "sk-123",
  });
  const parsed = JSON.parse(serialized);
  assert.equal(parsed.plan.confirmation_token, "confirm_nonce_1234567890");
  assert.equal(parsed.token, "[redacted]");
  assert.equal(parsed.access_token, "[redacted]");
  assert.equal(parsed.refresh_token, "[redacted]");
  assert.equal(parsed.password, "[redacted]");
  assert.equal(parsed.password_value, "[redacted]");
  assert.equal(parsed.secret, "[redacted]");
  assert.equal(parsed.authorization, "[redacted]");
  assert.equal(parsed.private_key, "[redacted]");
  assert.equal(parsed.api_key, "[redacted]");
});

test("worker documents multi-VPS guidance and starter-template contains no real tokens", () => {
  const worker = read("src/worker.ts");
  assert.match(worker, /version: "0\.4\.2"/);
  assert.match(worker, /Create a confirmation-gated plan for a VPS power action/);
  assert.match(worker, /auto-purged from R2 immediately/);
  assert.match(worker, /Batch multi-step non-interactive debug\/setup commands/);
  assert.match(worker, /Omit vpsOrderId when reusing one artifact across multiple VPS/);
  assert.match(worker, /unique idempotencyKey per target VPS/);

  const requiredFiles = [
    "starter-template/README.md",
    "starter-template/AGENTS.md",
    "starter-template/GEMINI.md",
    "starter-template/CLAUDE.md",
    "starter-template/.gitignore",
    "starter-template/.mcp.example.json",
    "starter-template/.codex/config.example.toml",
    "starter-template/.env.example",
    "starter-template/.agents/skills/nevps-setup-mcp/SKILL.md",
    "starter-template/.agents/skills/nevps-fleet-deploy/SKILL.md",
    "starter-template/.agents/skills/nevps-vps-doctor/SKILL.md",
    "starter-template/fleet/vps-fleet.example.json",
    "starter-template/artifacts/README.txt",
    "starter-template/scripts/upload-large.ps1",
    "starter-template/scripts/upload-large.sh",
    "starter-template/deploy-history.md",
  ];
  for (const rel of requiredFiles) {
    const content = read(rel);
    assert.ok(content.length > 0, `${rel} must be non-empty`);
    assert.doesNotMatch(content, /nevps_ct_[A-Za-z0-9_-]{8,}/, `${rel} must never contain a real token`);
    assert.doesNotMatch(content, /"password"\s*:/i, `${rel} must never contain VPS passwords`);
  }
});
