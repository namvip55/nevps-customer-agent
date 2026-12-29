import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const read = file => fs.readFileSync(new URL(`../${file}`, import.meta.url), "utf8");

test("MCP enforces out-of-band human approval and 20MB inline / 32MB request limits", () => {
  const worker = read("src/worker.ts");
  for (const tool of ["list_vps", "list_templates", "upload_artifact", "plan_deploy", "confirm_deploy", "deployment_status", "deployment_logs", "cancel_job", "rollback_deploy"]) {
    assert.match(worker, new RegExp(`registerTool\\(\\"${tool}\\"`));
  }
  assert.match(worker, /Missing bearer token/);
  assert.match(worker, /MAX_MCP_INLINE_BYTES = 20 \* 1024 \* 1024/);
  assert.match(worker, /MAX_MCP_REQUEST_BODY_BYTES = 32 \* 1024 \* 1024/);
  assert.match(worker, /cannot self-confirm/);
  assert.match(worker, /cannot self-approve rollback/);
  assert.doesNotMatch(worker, /arbitrary shell|exec_command/i);
});

test("API client keeps authentication on every request and has no plaintext secret", () => {
  const api = read("src/client/api.ts");
  assert.match(api, /headers\.set\("Authorization", `Bearer \$\{this\.token\}`\)/);
  assert.doesNotMatch(api, /SAFE_NONCE_KEYS/);
});

test("safeJson redacts ALL token and secret fields including confirmation_token", async () => {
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
  assert.equal(parsed.plan.confirmation_token, "[redacted]");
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
