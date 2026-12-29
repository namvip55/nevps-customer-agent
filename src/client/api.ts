export interface ApiResponse<T = unknown> { ok: boolean; data?: T; error?: string; [key: string]: unknown; }

export class NeVpsApi {
  constructor(private readonly baseUrl: string, private readonly token: string) {}

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const headers = new Headers(init.headers);
    headers.set("Authorization", `Bearer ${this.token}`);
    if (init.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
    const response = await fetch(`${this.baseUrl.replace(/\/$/, "")}${path}`, { ...init, headers });
    const body = await response.json().catch(() => ({ ok: false, error: `HTTP ${response.status}` })) as { ok?: boolean; error?: unknown; [key: string]: unknown };
    if (!response.ok || body?.ok === false) throw new Error(String(body?.error || `HTTP ${response.status}`));
    return body as T;
  }

  listVps() { return this.request("/api/customer-agent/vps"); }
  listTemplates() { return this.request("/api/customer-agent/templates"); }
  uploadArtifact(input: { fileName: string; contentType?: string; base64: string; vpsOrderId?: string }) {
    return this.request("/api/customer-agent/artifacts", { method: "POST", body: JSON.stringify(input) });
  }
  planDeploy(input: { vpsOrderId: string; templateSlug: string; artifactId: string; idempotencyKey: string }) {
    return this.request("/api/customer-agent/deployments/plan", { method: "POST", body: JSON.stringify(input) });
  }
  confirmDeploy(input: { planId: string; confirmationToken: string }) {
    return this.request("/api/customer-agent/deployments/confirm", { method: "POST", body: JSON.stringify(input) });
  }
  status(jobId: string) { return this.request(`/api/customer-agent/deployments/${encodeURIComponent(jobId)}`); }
  logs(jobId: string, after?: number) { return this.request(`/api/customer-agent/deployments/${encodeURIComponent(jobId)}/logs${after == null ? "" : `?after=${after}`}`); }
  cancel(jobId: string) { return this.request(`/api/customer-agent/deployments/${encodeURIComponent(jobId)}`, { method: "DELETE" }); }
  rollback(jobId: string) { return this.request(`/api/customer-agent/deployments/${encodeURIComponent(jobId)}/rollback`, { method: "POST" }); }
}

const SAFE_NONCE_KEYS = new Set(["confirmation_token"]);

export function safeJson(value: unknown) {
  return JSON.stringify(value, (key, v) => {
    if (
      typeof v === "string" &&
      !SAFE_NONCE_KEYS.has(key) &&
      /(token|password|secret|authorization|private.?key|api.?key)/i.test(key)
    ) {
      return "[redacted]";
    }
    return v;
  }, 2);
}



