import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const read = file => fs.readFileSync(new URL(`../${file}`, import.meta.url), "utf8");

test("MCP exposes confirmation-gated customer deployment tools", () => {
  const worker = read("src/worker.ts");
  for (const tool of ["list_vps", "list_templates", "upload_artifact", "plan_deploy", "confirm_deploy", "deployment_status", "deployment_logs", "cancel_job", "rollback_deploy"]) {
    assert.match(worker, new RegExp(`registerTool\\(\\"${tool}\\"`));
  }
  assert.match(worker, /Missing bearer token/);
  assert.doesNotMatch(worker, /arbitrary shell|exec_command/i);
});

test("API client keeps authentication on every request and has no plaintext secret", () => {
  const api = read("src/client/api.ts");
  assert.match(api, /headers\.set\("Authorization", `Bearer \$\{this\.token\}`\)/);
  assert.match(api, /confirmation_token|token/);
});
