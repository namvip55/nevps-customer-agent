import crypto from "node:crypto";
import { Client } from "ssh2";

export interface SshExecResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface SshTransport {
  connect(): Promise<{ hostKeyFingerprint: string }>;
  exec(command: string, opts?: { timeoutMs?: number }): Promise<SshExecResult>;
  uploadFile(localPath: string, remotePath: string): Promise<void>;
  close(): Promise<void>;
}

export type HostKeyPolicy = "tofu" | "strict";

export interface NodeSshOptions {
  host: string;
  port: number;
  username: string;
  password: string;
  connectTimeoutMs: number;
  defaultCmdTimeoutMs: number;
  expectedHostKeyFingerprint?: string | null;
  hostKeyPolicy?: HostKeyPolicy;
}

export function verifyHostKeyFingerprint(params: {
  actualFingerprint: string;
  expectedFingerprint?: string | null;
  policy: HostKeyPolicy;
}): { ok: true; pinned: boolean } | { ok: false; error: string } {
  const actual = params.actualFingerprint.trim();
  const expected = params.expectedFingerprint?.trim() || "";
  if (!actual.startsWith("SHA256:")) {
    return { ok: false, error: "Invalid SSH host key fingerprint format" };
  }
  if (!expected) {
    if (params.policy === "strict") {
      return {
        ok: false,
        error: `SSH host key is not pinned (strict policy). Observed ${actual}.`,
      };
    }
    return { ok: true, pinned: false };
  }
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(actual, "utf8");
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return {
      ok: false,
      error: `SSH host key mismatch! Expected ${expected} but got ${actual}. Possible MITM or OS reinstall (reset pinned key in /customer-agent).`,
    };
  }
  return { ok: true, pinned: true };
}

const MAX_CAPTURE_BYTES = 16 * 1024;

function appendCapped(chunks: Buffer[], total: { bytes: number }, chunk: Buffer) {
  if (total.bytes >= MAX_CAPTURE_BYTES) return;
  const remaining = MAX_CAPTURE_BYTES - total.bytes;
  if (chunk.length <= remaining) {
    chunks.push(chunk);
    total.bytes += chunk.length;
  } else {
    chunks.push(chunk.subarray(0, remaining));
    total.bytes += remaining;
  }
}

export class NodeSshTransport implements SshTransport {
  private readonly client = new Client();
  private hostKeyFingerprint = "";
  private hostKeyError: string | null = null;
  private closed = false;

  constructor(private readonly options: NodeSshOptions) {}

  async connect(): Promise<{ hostKeyFingerprint: string }> {
    return new Promise((resolve, reject) => {
      let settled = false;
      const onError = (err: Error) => {
        if (!settled) {
          settled = true;
          if (this.hostKeyError) {
            reject(new Error(this.hostKeyError));
            return;
          }
          reject(err);
        }
      };

      this.client.once("ready", () => {
        if (!settled) {
          settled = true;
          this.client.removeListener("error", onError);
          resolve({ hostKeyFingerprint: this.hostKeyFingerprint });
        }
      });

      this.client.once("error", onError);

      this.client.connect({
        host: this.options.host,
        port: this.options.port,
        username: this.options.username,
        password: this.options.password,
        readyTimeout: this.options.connectTimeoutMs,
        keepaliveInterval: 15000,
        keepaliveCountMax: 4,
        hostVerifier: (key: Buffer) => {
          const digest = crypto.createHash("sha256").update(key).digest("base64").replace(/=+$/, "");
          const actualFingerprint = `SHA256:${digest}`;
          this.hostKeyFingerprint = actualFingerprint;
          const check = verifyHostKeyFingerprint({
            actualFingerprint,
            expectedFingerprint: this.options.expectedHostKeyFingerprint,
            policy: this.options.hostKeyPolicy ?? "tofu",
          });
          if (!check.ok) {
            this.hostKeyError = check.error;
            return false;
          }
          return true;
        },
      });
    });
  }

  async exec(command: string, opts: { timeoutMs?: number } = {}): Promise<SshExecResult> {
    const timeoutMs = opts.timeoutMs ?? this.options.defaultCmdTimeoutMs;
    return new Promise((resolve, reject) => {
      let settled = false;
      let timer: NodeJS.Timeout | null = null;

      this.client.exec(command, { pty: false }, (err, stream) => {
        if (err) {
          if (!settled) {
            settled = true;
            reject(err);
          }
          return;
        }

        const outChunks: Buffer[] = [];
        const errChunks: Buffer[] = [];
        const outBytes = { bytes: 0 };
        const errBytes = { bytes: 0 };

        timer = setTimeout(() => {
          if (!settled) {
            settled = true;
            try {
              stream.close();
            } catch {
              // ignore close error
            }
            reject(new Error(`SSH command timed out after ${timeoutMs}ms`));
          }
        }, timeoutMs);

        stream.on("data", (chunk: Buffer) => appendCapped(outChunks, outBytes, chunk));
        stream.stderr.on("data", (chunk: Buffer) => appendCapped(errChunks, errBytes, chunk));
        stream.once("close", (code: number | null) => {
          if (timer) clearTimeout(timer);
          if (!settled) {
            settled = true;
            resolve({
              code: code ?? -1,
              stdout: Buffer.concat(outChunks).toString("utf8").trim(),
              stderr: Buffer.concat(errChunks).toString("utf8").trim(),
            });
          }
        });
        stream.once("error", (streamErr: Error) => {
          if (timer) clearTimeout(timer);
          if (!settled) {
            settled = true;
            reject(streamErr);
          }
        });
      });
    });
  }

  async uploadFile(localPath: string, remotePath: string): Promise<void> {
    return new Promise((resolve, reject) => {
      this.client.sftp((err, sftp) => {
        if (err) {
          reject(err);
          return;
        }
        sftp.fastPut(localPath, remotePath, { mode: 0o600 }, (putErr) => {
          try {
            sftp.end();
          } catch {
            // ignore
          }
          if (putErr) reject(putErr);
          else resolve();
        });
      });
    });
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    try {
      this.client.end();
    } catch {
      // ignore
    }
  }
}
