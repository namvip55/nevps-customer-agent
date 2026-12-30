import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { createRedactor } from "../src/redact.ts";
import {
  executeTemplateDeploy,
  executeTemplateRollback,
  hasUnsafeZipEntries,
  hasUnsafeZipModes,
  makeReleaseId,
  sanitizeRemoteFileName,
  shellQuote,
} from "../src/templates.ts";
import { verifyHostKeyFingerprint } from "../src/ssh-transport.ts";
import { runClaimedJob } from "../src/executor.ts";

function makeBaseJob(overrides = {}) {
  return {
    id: "11111111-2222-3333-4444-555555555555",
    status: "running",
    action: "deploy",
    attempt_count: 1,
    release_id: null,
    previous_release_id: null,
    vps_order_id: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
    vps: { id: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee", service_id: 32811, hostname: "game-01", os_name: "Ubuntu 22.04" },
    template: {
      slug: "game-zip-linux",
      name: "Game ZIP · Linux",
      kind: "game",
      manifest: { app_root: "/opt/nevps-app", service_name: "nevps-app", keep_releases: 3 },
    },
    artifact: { id: "99999999-8888-7777-6666-555555555555", file_name: "my-game.zip", file_size: 1024, content_type: "application/zip" },
    ssh_target: { host: "remote.io.vn", port: 13616, username: "root", password: "SuperSecretPassword!99", isNat: true },
    ...overrides,
  };
}

function createMockSsh(handler) {
  const calls = { exec: [], uploads: [], closed: false };
  return {
    calls,
    async connect() {
      return { hostKeyFingerprint: "SHA256:mockfingerprint" };
    },
    async exec(command) {
      calls.exec.push(command);
      return handler(command, calls);
    },
    async uploadFile(localPath, remotePath) {
      calls.uploads.push({ localPath, remotePath });
    },
    async close() {
      calls.closed = true;
    },
  };
}

test("redact masks SSH password, runner secret, bearer tokens, nevps_ct_ tokens, and private keys", () => {
  const redact = createRedactor(["SuperSecretPassword!99", "runner_secret_abc123456"]);
  const input =
    "login password=SuperSecretPassword!99 runner=runner_secret_abc123456 Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload tok=nevps_ct_1234567890abcdef -----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----";
  const output = redact(input);
  assert.doesNotMatch(output, /SuperSecretPassword!99/);
  assert.doesNotMatch(output, /runner_secret_abc123456/);
  assert.doesNotMatch(output, /eyJhbGciOiJIUzI1NiJ9/);
  assert.doesNotMatch(output, /nevps_ct_1234567890abcdef/);
  assert.doesNotMatch(output, /BEGIN OPENSSH PRIVATE KEY/);
  assert.match(output, /\[redacted\]/);
});

test("helpers quote shell strings, sanitize file names, and detect Zip Slip", () => {
  assert.equal(shellQuote("a'b;rm -rf /"), "'a'\\''b;rm -rf /'");
  assert.equal(sanitizeRemoteFileName("../../evil $(id).zip"), "evil___id_.zip");
  assert.equal(hasUnsafeZipEntries(["app/index.js", "app/config.json"]), null);
  assert.equal(hasUnsafeZipEntries(["app/../../etc/passwd"]), "app/../../etc/passwd");
  assert.equal(hasUnsafeZipEntries(["/etc/shadow"]), "/etc/shadow");
  assert.equal(hasUnsafeZipEntries(["C:\\Windows\\win.ini"]), "C:\\Windows\\win.ini");
  assert.equal(hasUnsafeZipEntries(["ok\0evil"]), "ok\0evil");
  assert.equal(hasUnsafeZipModes("-rw-r--r--  3.0 unx 12 tx defN 26-Dec-29 04:00 app/index.js"), null);
  assert.ok(hasUnsafeZipModes("lrwxrwxrwx  3.0 unx 10 tx stor 26-Dec-29 04:00 app/escape"));
  assert.ok(hasUnsafeZipModes("crw-rw-rw-  3.0 unx 0  bx stor 26-Dec-29 04:00 dev/null"));
  assert.equal(
    makeReleaseId("11111111-2222-3333-4444-555555555555", new Date("2026-12-29T04:00:00Z")),
    "20261229T040000Z-11111111"
  );
});

test("game-zip-linux deploy uploads via SFTP, verifies zip safety, switches symlink, checks health, and cleans staging", async () => {
  const logs = [];
  const ssh = createMockSsh((cmd) => {
    if (cmd.startsWith("readlink -f")) return { code: 0, stdout: "/opt/nevps-app/releases/20261228T010000Z-aaaaaaaa", stderr: "" };
    if (cmd.includes("sha256sum")) return { code: 0, stdout: "deadbeef1234567890abcdef  file.zip", stderr: "" };
    if (cmd.includes("command -v unzip")) return { code: 0, stdout: "", stderr: "" };
    if (cmd.startsWith("unzip -Z1")) return { code: 0, stdout: "server/start.sh\nserver/game.bin", stderr: "" };
    if (cmd.startsWith("test -f '/etc/systemd/system/")) return { code: 1, stdout: "", stderr: "" };
    if (cmd.startsWith("ls -1r")) {
      return {
        code: 0,
        stdout: [
          "20261229T040000Z-11111111",
          "20261228T010000Z-aaaaaaaa",
          "20261227T010000Z-bbbbbbbb",
          "20261226T010000Z-cccccccc",
        ].join("\n"),
        stderr: "",
      };
    }
    return { code: 0, stdout: "", stderr: "" };
  });

  const res = await executeTemplateDeploy({
    job: makeBaseJob(),
    localArtifactPath: "/tmp/my-game.zip",
    ssh,
    log: (level, message) => logs.push({ level, message }),
    checkCancelled: () => {},
    now: new Date("2026-12-29T04:00:00Z"),
  });

  assert.equal(res.releaseId, "20261229T040000Z-11111111");
  assert.equal(res.previousReleaseId, "20261228T010000Z-aaaaaaaa");
  assert.equal(res.healthCheckOk, true);
  assert.equal(ssh.calls.uploads.length, 1);
  assert.match(ssh.calls.uploads[0].remotePath, /\/opt\/nevps-app\/staging\/20261229T040000Z-11111111\/my-game\.zip$/);
  assert.ok(ssh.calls.exec.some((c) => c.startsWith("unzip -Z1")));
  assert.ok(ssh.calls.exec.some((c) => c.includes("ln -sfn '/opt/nevps-app/releases/20261229T040000Z-11111111' '/opt/nevps-app/current'")));
  assert.ok(ssh.calls.exec.some((c) => c.includes("rm -rf '/opt/nevps-app/releases/20261226T010000Z-cccccccc'")));
  assert.ok(logs.length > 0);
});

test("Zip Slip attack payload is rejected before extraction and never switches current symlink", async () => {
  const ssh = createMockSsh((cmd) => {
    if (cmd.startsWith("readlink -f")) return { code: 0, stdout: "", stderr: "" };
    if (cmd.includes("sha256sum")) return { code: 0, stdout: "abcd1234  evil.zip", stderr: "" };
    if (cmd.includes("command -v unzip")) return { code: 0, stdout: "", stderr: "" };
    if (cmd.startsWith("unzip -Z1")) return { code: 0, stdout: "ok/run.sh\n../../etc/cron.d/pwn", stderr: "" };
    return { code: 0, stdout: "", stderr: "" };
  });

  await assert.rejects(
    () =>
      executeTemplateDeploy({
        job: makeBaseJob(),
        localArtifactPath: "/tmp/evil.zip",
        ssh,
        log: () => {},
        checkCancelled: () => {},
        now: new Date("2026-12-29T04:00:00Z"),
      }),
    /Zip Slip/i
  );

  assert.equal(ssh.calls.exec.some((c) => c.startsWith("unzip -oq")), false);
  assert.equal(ssh.calls.exec.some((c) => c.startsWith("ln -sfn")), false);
});

test("tool-script-linux installs single script as executable entrypoint", async () => {
  const job = makeBaseJob({
    template: {
      slug: "tool-script-linux",
      name: "Tool script · Linux",
      kind: "tool",
      manifest: { app_root: "/opt/nevps-app", service_name: "nevps-app" },
    },
    artifact: { id: "99999999-8888-7777-6666-555555555555", file_name: "bot.sh", file_size: 256, content_type: "text/x-sh" },
  });
  const ssh = createMockSsh((cmd) => {
    if (cmd.startsWith("readlink -f")) return { code: 0, stdout: "", stderr: "" };
    if (cmd.includes("sha256sum")) return { code: 0, stdout: "feedface  bot.sh", stderr: "" };
    if (cmd.startsWith("test -f '/etc/systemd/system/")) return { code: 1, stdout: "", stderr: "" };
    return { code: 0, stdout: "", stderr: "" };
  });

  const res = await executeTemplateDeploy({
    job,
    localArtifactPath: "/tmp/bot.sh",
    ssh,
    log: () => {},
    checkCancelled: () => {},
    now: new Date("2026-12-29T04:00:00Z"),
  });

  assert.equal(res.healthCheckOk, true);
  assert.ok(ssh.calls.exec.some((c) => c.includes("chmod 755") && c.includes("/entrypoint")));
  assert.ok(ssh.calls.exec.some((c) => c.includes("test -x '/opt/nevps-app/current/entrypoint'")));
});

test("health check failure triggers automatic rollback to previousReleaseId", async () => {
  const logs = [];
  const ssh = createMockSsh((cmd) => {
    if (cmd.startsWith("readlink -f")) return { code: 0, stdout: "/opt/nevps-app/releases/20261228T010000Z-aaaaaaaa", stderr: "" };
    if (cmd.includes("sha256sum")) return { code: 0, stdout: "cafebabe  game.zip", stderr: "" };
    if (cmd.includes("command -v unzip")) return { code: 0, stdout: "", stderr: "" };
    if (cmd.startsWith("unzip -Z1")) return { code: 0, stdout: "app/index.js", stderr: "" };
    if (cmd.startsWith("test -f '/etc/systemd/system/")) return { code: 1, stdout: "", stderr: "" };
    if (cmd.includes("test -L '/opt/nevps-app/current'")) return { code: 1, stdout: "", stderr: "health failed" };
    return { code: 0, stdout: "", stderr: "" };
  });

  await assert.rejects(
    () =>
      executeTemplateDeploy({
        job: makeBaseJob(),
        localArtifactPath: "/tmp/game.zip",
        ssh,
        log: (level, message) => logs.push({ level, message }),
        checkCancelled: () => {},
        now: new Date("2026-12-29T04:00:00Z"),
      }),
    (err) => {
      assert.equal(err.details.autoRolledBack, true);
      assert.equal(err.details.previousReleaseId, "20261228T010000Z-aaaaaaaa");
      return true;
    }
  );

  assert.ok(
    ssh.calls.exec.some((c) =>
      c.includes("ln -sfn '/opt/nevps-app/releases/20261228T010000Z-aaaaaaaa' '/opt/nevps-app/current'")
    )
  );
  assert.ok(logs.some((l) => l.message.includes("Auto-rollback to 20261228T010000Z-aaaaaaaa completed")));
});

test("explicit rollback switches current back to previous_release_id and verifies health", async () => {
  const job = makeBaseJob({
    status: "rolling_back",
    action: "rollback",
    release_id: "20261229T040000Z-11111111",
    previous_release_id: "20261228T010000Z-aaaaaaaa",
  });
  const ssh = createMockSsh((cmd) => {
    if (cmd.startsWith("test -f '/etc/systemd/system/")) return { code: 1, stdout: "", stderr: "" };
    return { code: 0, stdout: "", stderr: "" };
  });

  const res = await executeTemplateRollback({
    job,
    ssh,
    log: () => {},
    checkCancelled: () => {},
  });

  assert.equal(res.rolledBackTo, "20261228T010000Z-aaaaaaaa");
  assert.ok(ssh.calls.exec.some((c) => c.includes("ln -sfn '/opt/nevps-app/releases/20261228T010000Z-aaaaaaaa' '/opt/nevps-app/current'")));
});

test("runClaimedJob aborts cleanly as cancelled when heartbeat returns active=false", async () => {
  const shippedLogs = [];
  let completed = null;
  const ssh = createMockSsh(async (cmd) => {
    if (cmd.startsWith("readlink -f")) {
      await new Promise((r) => setTimeout(r, 80));
      return { code: 0, stdout: "", stderr: "" };
    }
    return { code: 0, stdout: "", stderr: "" };
  });

  const client = {
    async claimJob() { return null; },
    async downloadArtifact(_jobId, dest) { await fs.writeFile(dest, "data"); },
    async heartbeat() { return false; },
    async appendLogs(_jobId, entries) { shippedLogs.push(...entries); },
    async completeJob(_jobId, payload) { completed = payload; return true; },
    async pinHostKey() { return { matched: true, expectedFingerprint: "SHA256:mockfingerprint" }; },
  };

  const outcome = await runClaimedJob({
    job: makeBaseJob(),
    client,
    runnerSecret: "runner_secret_abc123456",
    heartbeatIntervalMs: 15,
    sshConnectTimeoutMs: 1000,
    cmdTimeoutMs: 1000,
    createSsh: () => ssh,
  });

  assert.equal(outcome.status, "cancelled");
  assert.equal(completed?.status, "cancelled");
  assert.equal(ssh.calls.closed, true);
  assert.equal(shippedLogs.some((e) => e.message.includes("SuperSecretPassword!99")), false);
});

test("verifyHostKeyFingerprint enforces match, rejects mismatch, and rejects unpinned in strict mode", () => {
  const fpA = "SHA256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
  const fpB = "SHA256:BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";
  assert.deepEqual(
    verifyHostKeyFingerprint({ actualFingerprint: fpA, expectedFingerprint: fpA, policy: "strict" }),
    { ok: true, pinned: true }
  );
  assert.equal(
    verifyHostKeyFingerprint({ actualFingerprint: fpB, expectedFingerprint: fpA, policy: "tofu" }).ok,
    false
  );
  assert.equal(
    verifyHostKeyFingerprint({ actualFingerprint: fpA, expectedFingerprint: null, policy: "strict" }).ok,
    false
  );
  assert.deepEqual(
    verifyHostKeyFingerprint({ actualFingerprint: fpA, expectedFingerprint: null, policy: "tofu" }),
    { ok: true, pinned: false }
  );
});

test("executor aborts before downloading artifact when pinHostKey reports mismatch", async () => {
  let downloaded = false;
  let completed = null;
  const ssh = createMockSsh(async () => ({ code: 0, stdout: "", stderr: "" }));
  const client = {
    async claimJob() { return null; },
    async downloadArtifact() { downloaded = true; },
    async heartbeat() { return true; },
    async appendLogs() {},
    async completeJob(_jobId, payload) { completed = payload; return true; },
    async pinHostKey() {
      return {
        matched: false,
        expectedFingerprint: "SHA256:CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC",
      };
    },
  };

  const outcome = await runClaimedJob({
    job: makeBaseJob(),
    client,
    runnerSecret: "runner_secret_abc123456",
    heartbeatIntervalMs: 5000,
    sshConnectTimeoutMs: 1000,
    cmdTimeoutMs: 1000,
    createSsh: () => ssh,
  });

  assert.equal(outcome.status, "failed");
  assert.equal(downloaded, false);
  assert.match(String(completed?.lastError || ""), /mismatch/i);
});

test("ZIP symlink mode and post-extraction symlink scan both block release promotion", async () => {
  const sshMode = createMockSsh((cmd) => {
    if (cmd.startsWith("readlink -f")) return { code: 0, stdout: "", stderr: "" };
    if (cmd.includes("sha256sum")) return { code: 0, stdout: "abcd1234  link.zip", stderr: "" };
    if (cmd.includes("command -v unzip")) return { code: 0, stdout: "", stderr: "" };
    if (cmd.startsWith("unzip -Z1")) return { code: 0, stdout: "app/link", stderr: "" };
    if (cmd.startsWith("unzip -Z ")) return { code: 0, stdout: "lrwxrwxrwx  3.0 unx 12 tx stor 26-Dec-29 04:00 app/link", stderr: "" };
    return { code: 0, stdout: "", stderr: "" };
  });

  await assert.rejects(
    () =>
      executeTemplateDeploy({
        job: makeBaseJob(),
        localArtifactPath: "/tmp/link.zip",
        ssh: sshMode,
        log: () => {},
        checkCancelled: () => {},
        now: new Date("2026-12-29T04:00:00Z"),
      }),
    /symlink/i
  );
  assert.equal(sshMode.calls.exec.some((c) => c.startsWith("unzip -oq")), false);

  const sshPost = createMockSsh((cmd) => {
    if (cmd.startsWith("readlink -f")) return { code: 0, stdout: "", stderr: "" };
    if (cmd.includes("sha256sum")) return { code: 0, stdout: "abcd1234   sneaky.zip", stderr: "" };
    if (cmd.includes("command -v unzip")) return { code: 0, stdout: "", stderr: "" };
    if (cmd.startsWith("unzip -Z1")) return { code: 0, stdout: "app/ok.txt", stderr: "" };
    if (cmd.startsWith("unzip -Z ")) return { code: 0, stdout: "-rw-r--r--  3.0 unx 12 tx defN 26-Dec-29 04:00 app/ok.txt", stderr: "" };
    if (cmd.startsWith("find ")) return { code: 0, stdout: "/opt/nevps-app/staging/20261229T040000Z-11111111/extracted/evil-link", stderr: "" };
    return { code: 0, stdout: "", stderr: "" };
  });

  await assert.rejects(
    () =>
      executeTemplateDeploy({
        job: makeBaseJob(),
        localArtifactPath: "/tmp/sneaky.zip",
        ssh: sshPost,
        log: () => {},
        checkCancelled: () => {},
        now: new Date("2026-12-29T04:00:00Z"),
      }),
    /symlink/i
  );
  assert.equal(sshPost.calls.exec.some((c) => c.includes("ln -sfn")), false);
  assert.equal(sshPost.calls.exec.some((c) => c.includes("&& mv ")), false);
});

test("executor handles ops playbook success, exec non-zero exit, and redacts secrets in stdout/stderr", async () => {
  let completedOk = null;
  const shippedOk = [];
  const sshOk = createMockSsh(async (cmd) => {
    assert.match(cmd, /^printf '%s' '[A-Za-z0-9+/=]+' \| base64 -d \| bash$/);
    return {
      code: 0,
      stdout: "RAM_OK free=1.2G secret=SuperSecretPassword!99",
      stderr: "",
    };
  });
  const okClient = {
    async claimJob() { return null; },
    async downloadArtifact() { throw new Error("ops job must not download artifact"); },
    async heartbeat() { return true; },
    async appendLogs(_jobId, entries) { shippedOk.push(...entries); },
    async completeJob(_jobId, payload) { completedOk = payload; return true; },
    async pinHostKey() { return { matched: true, expectedFingerprint: "SHA256:mockfingerprint" }; },
  };
  const okOutcome = await runClaimedJob({
    job: makeBaseJob({
      action: "ops",
      artifact: null,
      template: { slug: "ops-playbook-linux", name: "Ops Playbook", kind: "ops", manifest: { os_family: "linux", mode: "playbook" } },
      ops: { mode: "playbook", playbook_id: "full_diagnose", command: "free -h", timeout_sec: 60 },
    }),
    client: okClient,
    runnerSecret: "runner_secret_abc123456",
    heartbeatIntervalMs: 5000,
    sshConnectTimeoutMs: 1000,
    cmdTimeoutMs: 1000,
    createSsh: () => sshOk,
  });
  assert.equal(okOutcome.status, "succeeded");
  assert.equal(completedOk?.status, "succeeded");
  assert.equal(completedOk?.result?.exit_code, 0);
  assert.equal(completedOk?.result?.playbook_id, "full_diagnose");
  assert.doesNotMatch(String(completedOk?.result?.stdout || ""), /SuperSecretPassword!99/);
  assert.equal(shippedOk.some((e) => e.message.includes("SuperSecretPassword!99")), false);

  let completedFail = null;
  const sshFail = createMockSsh(async () => ({
    code: 2,
    stdout: "",
    stderr: "boom SuperSecretPassword!99",
  }));
  const failClient = {
    async claimJob() { return null; },
    async downloadArtifact() {},
    async heartbeat() { return true; },
    async appendLogs() {},
    async completeJob(_jobId, payload) { completedFail = payload; return true; },
    async pinHostKey() { return { matched: true, expectedFingerprint: "SHA256:mockfingerprint" }; },
  };
  const failOutcome = await runClaimedJob({
    job: makeBaseJob({
      action: "ops",
      artifact: null,
      template: { slug: "ops-exec-linux", name: "Ops Exec", kind: "ops", manifest: { os_family: "linux", mode: "exec" } },
      ops: { mode: "exec", command: "exit 2", timeout_sec: 30 },
    }),
    client: failClient,
    runnerSecret: "runner_secret_abc123456",
    heartbeatIntervalMs: 5000,
    sshConnectTimeoutMs: 1000,
    cmdTimeoutMs: 1000,
    createSsh: () => sshFail,
  });
  assert.equal(failOutcome.status, "failed");
  assert.equal(completedFail?.result?.exit_code, 2);
  assert.doesNotMatch(String(completedFail?.lastError || ""), /SuperSecretPassword!99/);
});
