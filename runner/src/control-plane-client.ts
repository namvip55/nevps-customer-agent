import fs from "node:fs";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as WebReadableStream } from "node:stream/web";

export type JobLogLevel = "info" | "warn" | "error";

export interface ClaimedJob {
  id: string;
  status: "running" | "rolling_back";
  action: "deploy" | "rollback" | "ops";
  attempt_count: number;
  release_id: string | null;
  previous_release_id: string | null;
  vps_order_id: string;
  vps: {
    id: string;
    service_id: number | string | null;
    hostname: string | null;
    os_name: string | null;
  };
  template: {
    slug: string;
    name: string;
    kind: "game" | "tool" | "ops";
    manifest: Record<string, unknown>;
  };
  artifact: {
    id: string;
    file_name: string;
    file_size: number;
    content_type: string | null;
  } | null;
  ops?: {
    mode: "playbook" | "exec";
    playbook_id?: string | null;
    command: string;
    timeout_sec?: number;
  };
  ssh_target: {
    host: string;
    port: number;
    username: string;
    password: string;
    isNat: boolean;
    expectedHostKeyFingerprint?: string | null;
  };
}

export interface LogEntry {
  level: JobLogLevel;
  message: string;
}

export interface CompleteJobPayload {
  status: "succeeded" | "failed" | "rolled_back" | "cancelled";
  releaseId?: string | null;
  previousReleaseId?: string | null;
  lastError?: string | null;
  result?: Record<string, unknown>;
}

export interface ControlPlaneClient {
  claimJob(): Promise<ClaimedJob | null>;
  downloadArtifact(jobId: string, destinationPath: string): Promise<void>;
  heartbeat(jobId: string): Promise<boolean>;
  appendLogs(jobId: string, entries: LogEntry[]): Promise<void>;
  completeJob(jobId: string, payload: CompleteJobPayload): Promise<boolean>;
  pinHostKey(
    jobId: string,
    payload: { fingerprint: string; host: string; port: number }
  ): Promise<{ matched: boolean; expectedFingerprint: string }>;
}

export class HttpControlPlaneClient implements ControlPlaneClient {
  private readonly baseUrl: string;

  constructor(
    baseUrl: string,
    private readonly secret: string,
    private readonly runnerId: string,
    private readonly leaseSeconds: number
  ) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
  }

  private headers(extra?: Record<string, string>): Record<string, string> {
    return {
      Authorization: `Bearer ${this.secret}`,
      "x-nevps-runner-id": this.runnerId,
      ...extra,
    };
  }

  private async postJson<T>(path: string, body: Record<string, unknown>): Promise<T> {
    const response = await fetch(`${this.baseUrl}${path}`, {
      method: "POST",
      headers: this.headers({ "Content-Type": "application/json" }),
      body: JSON.stringify({ runnerId: this.runnerId, ...body }),
    });
    const payload = (await response.json().catch(() => ({ ok: false, error: `HTTP ${response.status}` }))) as {
      ok?: boolean;
      error?: string;
    } & T;
    if (!response.ok || payload.ok === false) {
      throw new Error(payload.error || `Control plane HTTP ${response.status}`);
    }
    return payload;
  }

  async claimJob(): Promise<ClaimedJob | null> {
    const data = await this.postJson<{ job: ClaimedJob | null }>(
      "/api/customer-agent/runner/claim",
      { leaseSeconds: this.leaseSeconds }
    );
    return data.job ?? null;
  }

  async downloadArtifact(jobId: string, destinationPath: string): Promise<void> {
    const response = await fetch(
      `${this.baseUrl}/api/customer-agent/runner/jobs/${encodeURIComponent(jobId)}/artifact`,
      {
        method: "GET",
        headers: this.headers(),
      }
    );
    if (!response.ok || !response.body) {
      const text = await response.text().catch(() => "");
      throw new Error(`Artifact download failed (HTTP ${response.status}): ${text.slice(0, 200)}`);
    }
    const readable = Readable.fromWeb(response.body as unknown as WebReadableStream);
    const writable = fs.createWriteStream(destinationPath, { mode: 0o600 });
    await pipeline(readable, writable);
  }

  async heartbeat(jobId: string): Promise<boolean> {
    const data = await this.postJson<{ active: boolean }>(
      `/api/customer-agent/runner/jobs/${encodeURIComponent(jobId)}/heartbeat`,
      { leaseSeconds: this.leaseSeconds }
    );
    return Boolean(data.active);
  }

  async appendLogs(jobId: string, entries: LogEntry[]): Promise<void> {
    if (!entries.length) return;
    await this.postJson<{ count: number }>(
      `/api/customer-agent/runner/jobs/${encodeURIComponent(jobId)}/logs`,
      { entries }
    );
  }

  async completeJob(jobId: string, payload: CompleteJobPayload): Promise<boolean> {
    const data = await this.postJson<{ updated: boolean }>(
      `/api/customer-agent/runner/jobs/${encodeURIComponent(jobId)}/complete`,
      {
        status: payload.status,
        releaseId: payload.releaseId ?? null,
        previousReleaseId: payload.previousReleaseId ?? null,
        lastError: payload.lastError ?? null,
        result: payload.result ?? {},
      }
    );
    return Boolean(data.updated);
  }

  async pinHostKey(
    jobId: string,
    payload: { fingerprint: string; host: string; port: number }
  ): Promise<{ matched: boolean; expectedFingerprint: string }> {
    const data = await this.postJson<{ matched: boolean; expectedFingerprint: string }>(
      `/api/customer-agent/runner/jobs/${encodeURIComponent(jobId)}/host-key`,
      payload
    );
    return {
      matched: Boolean(data.matched),
      expectedFingerprint: String(data.expectedFingerprint ?? ""),
    };
  }
}
