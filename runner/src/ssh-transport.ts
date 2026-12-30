import crypto from "node:crypto";
import { Client } from "ssh2";

export interface SshExecResult {
  code: number;
  stdout: string;
  stderr: string;
  stdoutTruncated?: boolean;
  stderrTruncated?: boolean;
}

export interface SshExecOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
  maxCaptureBytes?: number;
}

export interface SshTransport {
  connect(): Promise<{ hostKeyFingerprint: string }>;
  exec(command: string, opts?: SshExecOptions): Promise<SshExecResult>;
  uploadFile(localPath: string, remotePath: string): Promise<void>;
  close(): Promise<void>;
}

export class SshExecAbortedError extends Error {
  constructor(message = "SSH command aborted") {
    super(message);
    this.name = "AbortError";
  }
}

export class SshExecTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`SSH command timed out after ${timeoutMs}ms`);
    this.name = "TimeoutError";
  }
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

const DEFAULT_MAX_CAPTURE_BYTES = 16 * 1024;

export class TailBuffer {
  private chunks: Buffer[] = [];
  private totalBytes = 0;
  public truncated = false;

  constructor(private readonly maxBytes: number) {}

  append(chunk: Buffer): void {
    if (chunk.length === 0) return;
    if (chunk.length >= this.maxBytes) {
      this.chunks = [chunk.subarray(chunk.length - this.maxBytes)];
      this.totalBytes = this.maxBytes;
      this.truncated = true;
      return;
    }
    this.chunks.push(chunk);
    this.totalBytes += chunk.length;
    while (this.totalBytes > this.maxBytes && this.chunks.length > 0) {
      this.truncated = true;
      const overflow = this.totalBytes - this.maxBytes;
      const first = this.chunks[0];
      if (first.length <= overflow) {
        this.chunks.shift();
        this.totalBytes -= first.length;
      } else {
        this.chunks[0] = first.subarray(overflow);
        this.totalBytes -= overflow;
      }
    }
  }

  toString(): string {
    return Buffer.concat(this.chunks).toString("utf8").trim();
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

  async exec(command: string, opts: SshExecOptions = {}): Promise<SshExecResult> {
    if (opts.signal?.aborted) {
      throw new SshExecAbortedError();
    }
    const timeoutMs = opts.timeoutMs ?? this.options.defaultCmdTimeoutMs;
    const maxCaptureBytes = opts.maxCaptureBytes ?? DEFAULT_MAX_CAPTURE_BYTES;

    return new Promise((resolve, reject) => {
      let settled = false;
      let timer: NodeJS.Timeout | null = null;
      let activeStream: { close(): void; destroy?: () => void } | null = null;

      const cleanup = () => {
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        if (opts.signal) {
          opts.signal.removeEventListener("abort", onAbort);
        }
      };

      const closeActiveStream = () => {
        if (!activeStream) return;
        try {
          activeStream.close();
        } catch {
          // ignore close error
        }
        try {
          activeStream.destroy?.();
        } catch {
          // ignore destroy error
        }
      };

      const onAbort = () => {
        if (!settled) {
          settled = true;
          cleanup();
          closeActiveStream();
          reject(new SshExecAbortedError());
        }
      };

      if (opts.signal) {
        opts.signal.addEventListener("abort", onAbort, { once: true });
      }

      this.client.exec(command, { pty: false }, (err, stream) => {
        if (err) {
          if (!settled) {
            settled = true;
            cleanup();
            reject(err);
          }
          return;
        }

        activeStream = stream;
        if (opts.signal?.aborted) {
          onAbort();
          return;
        }

        const outBuf = new TailBuffer(maxCaptureBytes);
        const errBuf = new TailBuffer(maxCaptureBytes);

        timer = setTimeout(() => {
          if (!settled) {
            settled = true;
            cleanup();
            closeActiveStream();
            reject(new SshExecTimeoutError(timeoutMs));
          }
        }, timeoutMs);

        stream.on("data", (chunk: Buffer) => outBuf.append(chunk));
        stream.stderr.on("data", (chunk: Buffer) => errBuf.append(chunk));
        stream.once("close", (code: number | null) => {
          if (!settled) {
            settled = true;
            cleanup();
            resolve({
              code: code ?? -1,
              stdout: outBuf.toString(),
              stderr: errBuf.toString(),
              stdoutTruncated: outBuf.truncated,
              stderrTruncated: errBuf.truncated,
            });
          }
        });
        stream.once("error", (streamErr: Error) => {
          if (!settled) {
            settled = true;
            cleanup();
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
