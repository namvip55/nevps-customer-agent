import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { ClaimedJob, ControlPlaneClient, LogEntry } from "./control-plane-client.js";
import { createRedactor } from "./redact.js";
import { NodeSshTransport, type HostKeyPolicy, type SshTransport } from "./ssh-transport.js";
import {
  DeployError,
  executeTemplateDeploy,
  executeTemplateRollback,
  sanitizeRemoteFileName,
} from "./templates.js";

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

export async function runClaimedJob(options: RunJobOptions): Promise<{
  status: "succeeded" | "failed" | "rolled_back" | "cancelled";
}> {
  const { job, client, runnerSecret, heartbeatIntervalMs, sshConnectTimeoutMs, cmdTimeoutMs } = options;
  const redact = createRedactor([job.ssh_target.password, runnerSecret]);
  const logQueue: LogEntry[] = [];
  let flushChain = Promise.resolve();
  let cancelled = false;

  const enqueueLog = (level: LogEntry["level"], message: string) => {
    logQueue.push({ level, message: redact(message) });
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
        if (!active) cancelled = true;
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
      enqueueLog(
        "info",
        `Executing Linux ops (${opsMode}${playbookId ? `: ${playbookId}` : ""}, timeout=${timeoutSec}s).`
      );
      await flushLogs();
      checkCancelled();

      const commandB64 = Buffer.from(command, "utf8").toString("base64");
      const execRes = await ssh.exec(`printf '%s' '${commandB64}' | base64 -d | bash`, {
        timeoutMs: timeoutSec * 1000,
      });
      checkCancelled();

      const stdoutTail = redact(execRes.stdout || "").slice(-12_000);
      const stderrTail = redact(execRes.stderr || "").slice(-12_000);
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
          : redact(stderrTail || stdoutTail || `Command exited with code ${execRes.code}`).slice(0, 1500);
      await client.completeJob(job.id, {
        status,
        lastError,
        result: {
          ops_mode: opsMode,
          playbook_id: playbookId,
          exit_code: execRes.code,
          stdout: stdoutTail,
          stderr: stderrTail,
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

    const message = redact(err instanceof Error ? err.message : String(err));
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
