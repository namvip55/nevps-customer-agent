import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { ClaimedJob, ControlPlaneClient, LogEntry } from "./control-plane-client.js";
import { createRedactor } from "./redact.js";
import {
  NodeSshTransport,
  type HostKeyPolicy,
  type SshTransport,
} from "./ssh-transport.js";
import {
  DeployError,
  executeTemplateDeploy,
  executeTemplateRollback,
  sanitizeRemoteFileName,
  shellQuote,
} from "./templates.js";

const MAX_OPS_RESULT_CHARS = 12_000;
const OPS_CAPTURE_BYTES = 64 * 1024;

export interface RunJobOptions {
  job: ClaimedJob;
  client: ControlPlaneClient;
  runnerSecret: string;
  heartbeatIntervalMs: number;
  sshConnectTimeoutMs: number;
  cmdTimeoutMs: number;
  hostKeyPolicy?: HostKeyPolicy;
  createSsh?: (job: ClaimedJob) => SshTransport;
}

class CancelledError extends Error {
  constructor() {
    super("Job cancelled by customer");
    this.name = "CancelledError";
  }
}

export function buildLinuxOpsPreflightCommand(): string {
  return [
    'for bin in bash base64; do command -v "$bin" >/dev/null 2>&1 || { echo "MISSING_BIN:$bin" >&2; exit 127; }; done',
    'if command -v setsid >/dev/null 2>&1; then echo "PREFLIGHT_OK:setsid=1"; else echo "PREFLIGHT_OK:setsid=0"; fi',
  ].join("; ");
}

export function buildLinuxOpsExecCommand(params: {
  commandB64: string;
  scriptPath: string;
  pidFile: string;
  useSetsid: boolean;
}): string {
  const qScript = shellQuote(params.scriptPath);
  const qPid = shellQuote(params.pidFile);
  const launchLine = params.useSetsid
    ? `setsid bash -c 'printf "%s\\n" "$$" > "$1"; exec bash "$2"' _ "$PIDFILE" "$SCRIPT" &`
    : `bash -c 'printf "%s\\n" "$$" > "$1"; exec bash "$2"' _ "$PIDFILE" "$SCRIPT" &`;

  return [
    "umask 077",
    `SCRIPT=${qScript}`,
    `PIDFILE=${qPid}`,
    'cleanup() { rm -f "$SCRIPT" "$PIDFILE"; }',
    "trap cleanup EXIT",
    `printf '%s' '${params.commandB64}' | base64 -d > "$SCRIPT"`,
    'chmod 700 "$SCRIPT"',
    launchLine,
    "PID=$!",
    '[ -s "$PIDFILE" ] || printf "%s\\n" "$PID" > "$PIDFILE"',
    'wait "$PID"',
    "RC=$?",
    'exit "$RC"',
  ].join("\n");
}

export function buildLinuxOpsKillCommand(params: {
  scriptPath: string;
  pidFile: string;
}): string {
  const qScript = shellQuote(params.scriptPath);
  const qPid = shellQuote(params.pidFile);
  return [
    `PIDFILE=${qPid}`,
    `SCRIPT=${qScript}`,
    'if [ -f "$PIDFILE" ]; then',
    '  PID=$(tr -dc "0-9" < "$PIDFILE" 2>/dev/null || true)',
    '  if [ -n "$PID" ]; then',
    '    kill -TERM -"$PID" 2>/dev/null || kill -TERM "$PID" 2>/dev/null || true',
    "    sleep 2",
    '    kill -KILL -"$PID" 2>/dev/null || kill -KILL "$PID" 2>/dev/null || true',
    "  fi",
    "fi",
    'rm -f "$PIDFILE" "$SCRIPT"',
  ].join("\n");
}

export async function runClaimedJob(options: RunJobOptions): Promise<{
  status: "succeeded" | "failed" | "rolled_back" | "cancelled";
}> {
  const { job, client, runnerSecret, heartbeatIntervalMs, sshConnectTimeoutMs, cmdTimeoutMs } = options;
  const redact = createRedactor([job.ssh_target.password, runnerSecret]);
  const logQueue: LogEntry[] = [];
  let flushChain = Promise.resolve();
  let cancelled = false;
  const abortController = new AbortController();

  const enqueueLog = (level: LogEntry["level"], message: string) => {
    logQueue.push({ level, message: redact(message, 2000) });
  };

  const flushLogs = async () => {
    if (logQueue.length === 0) return;
    const batch = logQueue.splice(0, 50);
    flushChain = flushChain.then(() =>
      client.appendLogs(job.id, batch).catch(() => {
        // Best-effort log shipping
      })
    );
    await flushChain;
  };

  const checkCancelled = () => {
    if (cancelled) throw new CancelledError();
  };

  const heartbeatTimer = setInterval(() => {
    void (async () => {
      try {
        const active = await client.heartbeat(job.id);
        if (!active) {
          cancelled = true;
          abortController.abort();
        }
      } catch {
        // Keep trying on transient heartbeat error
      }
      await flushLogs();
    })();
  }, heartbeatIntervalMs);

  let tempDir: string | null = null;
  let ssh: SshTransport | null = null;

  try {
    ssh = options.createSsh
      ? options.createSsh(job)
      : new NodeSshTransport({
          host: job.ssh_target.host,
          port: job.ssh_target.port,
          username: job.ssh_target.username,
          password: job.ssh_target.password,
          connectTimeoutMs: sshConnectTimeoutMs,
          defaultCmdTimeoutMs: cmdTimeoutMs,
          expectedHostKeyFingerprint: job.ssh_target.expectedHostKeyFingerprint ?? null,
          hostKeyPolicy: options.hostKeyPolicy ?? "tofu",
        });

    enqueueLog("info", `Connecting via SSH to ${job.ssh_target.host}:${job.ssh_target.port} as ${job.ssh_target.username}.`);
    const { hostKeyFingerprint } = await ssh.connect();
    if (!job.ssh_target.expectedHostKeyFingerprint && hostKeyFingerprint) {
      const pin = await client.pinHostKey(job.id, {
        fingerprint: hostKeyFingerprint,
        host: job.ssh_target.host,
        port: job.ssh_target.port,
      });
      if (!pin.matched) {
        throw new DeployError(
          `SSH host key mismatch on pin! Expected ${pin.expectedFingerprint} but got ${hostKeyFingerprint}.`
        );
      }
      enqueueLog("info", `SSH host key pinned (${hostKeyFingerprint}).`);
    } else {
      enqueueLog("info", `SSH host key verified (${hostKeyFingerprint || "pinned"}).`);
    }
    await flushLogs();

    if (job.action === "ops" || job.template.kind === "ops") {
      const command = job.ops?.command ?? "";
      if (!command.trim()) {
        throw new DeployError("Ops command payload missing from claimed job.");
      }
      const timeoutSec = Math.min(
        300,
        Math.max(10, Math.round(job.ops?.timeout_sec ?? 120))
      );
      const opsMode = job.ops?.mode ?? "playbook";
      const playbookId = job.ops?.playbook_id ?? null;

      checkCancelled();
      const preflight = await ssh.exec(buildLinuxOpsPreflightCommand(), {
        timeoutMs: 15_000,
        signal: abortController.signal,
      });
      checkCancelled();
      if (preflight.code !== 0) {
        const missingDetail = redact(preflight.stderr || preflight.stdout || `exit code ${preflight.code}`, 300);
        throw new DeployError(
          `Preflight Linux thất bại: VPS thiếu tiện ích bắt buộc (cần bash và base64). Chi tiết: ${missingDetail}`
        );
      }
      const useSetsid = preflight.stdout.includes("setsid=1");
      if (!useSetsid) {
        enqueueLog("warn", "Target VPS does not have setsid; falling back to bash PID tracking.");
      }

      const safeTag = job.id.replace(/[^a-zA-Z0-9]/g, "").slice(0, 16) || "job";
      const scriptPath = `/tmp/nevps-ops-${safeTag}.sh`;
      const pidFile = `/tmp/nevps-ops-${safeTag}.pid`;

      enqueueLog(
        "info",
        `Executing Linux ops (${opsMode}${playbookId ? `: ${playbookId}` : ""}, timeout=${timeoutSec}s, setsid=${useSetsid ? "on" : "off"}).`
      );
      await flushLogs();
      checkCancelled();

      const commandB64 = Buffer.from(command, "utf8").toString("base64");
      const wrappedCmd = buildLinuxOpsExecCommand({
        commandB64,
        scriptPath,
        pidFile,
        useSetsid,
      });

      let execRes;
      try {
        execRes = await ssh.exec(wrappedCmd, {
          timeoutMs: timeoutSec * 1000,
          signal: abortController.signal,
          maxCaptureBytes: OPS_CAPTURE_BYTES,
        });
      } catch (execErr) {
        const errName = execErr instanceof Error ? execErr.name : "";
        const isAbort = cancelled || errName === "AbortError";
        const isTimeout = errName === "TimeoutError" || /timed out/i.test(String(execErr));
        if (isAbort || isTimeout) {
          enqueueLog(
            "warn",
            isAbort
              ? "Job cancelled while running; sending TERM/KILL to remote Linux process group."
              : `Linux ops exceeded ${timeoutSec}s timeout; sending TERM/KILL to remote process group.`
          );
          await ssh
            .exec(buildLinuxOpsKillCommand({ scriptPath, pidFile }), { timeoutMs: 10_000 })
            .catch(() => {});
          if (isAbort) {
            throw new CancelledError();
          }
          throw new DeployError(
            `Lệnh Linux vượt quá thời gian chờ ${timeoutSec}s và đã gửi tín hiệu dừng tiến trình từ xa.`
          );
        }
        throw execErr;
      }

      if (cancelled) {
        await ssh
          .exec(buildLinuxOpsKillCommand({ scriptPath, pidFile }), { timeoutMs: 10_000 })
          .catch(() => {});
        throw new CancelledError();
      }

      const redactedStdout = redact(execRes.stdout || "");
      const redactedStderr = redact(execRes.stderr || "");
      const stdoutTruncated =
        Boolean(execRes.stdoutTruncated) || redactedStdout.length > MAX_OPS_RESULT_CHARS;
      const stderrTruncated =
        Boolean(execRes.stderrTruncated) || redactedStderr.length > MAX_OPS_RESULT_CHARS;
      const stdoutTail = redactedStdout.slice(-MAX_OPS_RESULT_CHARS);
      const stderrTail = redactedStderr.slice(-MAX_OPS_RESULT_CHARS);

      const outLines = stdoutTail
        .split(/\r?\n/)
        .filter((line) => line.trim().length > 0)
        .slice(0, 40);
      for (const line of outLines) {
        enqueueLog("info", line.slice(0, 1800));
      }
      const errLines = stderrTail
        .split(/\r?\n/)
        .filter((line) => line.trim().length > 0)
        .slice(0, 15);
      for (const line of errLines) {
        enqueueLog("warn", line.slice(0, 1800));
      }
      await flushLogs();

      const status = execRes.code === 0 ? "succeeded" : "failed";
      const lastError =
        execRes.code === 0
          ? null
          : redact(stderrTail || stdoutTail || `Command exited with code ${execRes.code}`, 1500);
      await client.completeJob(job.id, {
        status,
        lastError,
        result: {
          ops_mode: opsMode,
          playbook_id: playbookId,
          exit_code: execRes.code,
          stdout: stdoutTail,
          stderr: stderrTail,
          stdout_truncated: stdoutTruncated,
          stderr_truncated: stderrTruncated,
        },
      });
      return { status };
    }

    if (job.action === "rollback") {
      const result = await executeTemplateRollback({
        job,
        ssh,
        log: enqueueLog,
        checkCancelled,
      });
      await flushLogs();
      await client.completeJob(job.id, {
        status: "rolled_back",
        releaseId: result.rolledBackTo,
        previousReleaseId: result.previousReleaseId,
        result: {
          rolled_back_to: result.rolledBackTo,
          service_restarted: result.serviceRestarted,
          health_check_ok: result.healthCheckOk,
        },
      });
      return { status: "rolled_back" };
    }

    if (!job.artifact) {
      throw new DeployError("Artifact metadata missing from claimed job.");
    }

    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "nevps-artifact-"));
    const localArtifactPath = path.join(tempDir, sanitizeRemoteFileName(job.artifact.file_name));
    enqueueLog("info", `Downloading artifact ${job.artifact.file_name} (${job.artifact.file_size} bytes).`);
    await client.downloadArtifact(job.id, localArtifactPath);

    const result = await executeTemplateDeploy({
      job,
      localArtifactPath,
      ssh,
      log: enqueueLog,
      checkCancelled,
    });
    await flushLogs();
    await client.completeJob(job.id, {
      status: "succeeded",
      releaseId: result.releaseId,
      previousReleaseId: result.previousReleaseId,
      result: {
        sha256: result.sha256,
        service_restarted: result.serviceRestarted,
        health_check_ok: result.healthCheckOk,
      },
    });
    return { status: "succeeded" };
  } catch (err) {
    if (err instanceof CancelledError) {
      enqueueLog("warn", "Execution aborted because job is no longer active/cancelled.");
      await flushLogs();
      await client.completeJob(job.id, {
        status: "cancelled",
        lastError: "Job cancelled while running",
      }).catch(() => false);
      return { status: "cancelled" };
    }

    const message = redact(err instanceof Error ? err.message : String(err), 1800);
    const details = err instanceof DeployError ? err.details : {};
    enqueueLog("error", message);
    await flushLogs();
    await client.completeJob(job.id, {
      status: "failed",
      releaseId: details.releaseId ?? job.release_id ?? null,
      previousReleaseId: details.previousReleaseId ?? job.previous_release_id ?? null,
      lastError: message,
      result: {
        auto_rolled_back: Boolean(details.autoRolledBack),
      },
    });
    return { status: "failed" };
  } finally {
    clearInterval(heartbeatTimer);
    if (ssh) await ssh.close().catch(() => {});
    if (tempDir) await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
    await flushLogs();
  }
}
