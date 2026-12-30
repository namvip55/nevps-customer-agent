export type Redactor = (input: string, maxLength?: number) => string;

export function createRedactor(secrets: string[] = []): Redactor {
  const uniqueSecrets = [...new Set(secrets.filter((s) => typeof s === "string" && s.length >= 4))].sort(
    (a, b) => b.length - a.length
  );

  return (input: string, maxLength?: number): string => {
    let out = String(input ?? "");
    for (const secret of uniqueSecrets) {
      out = out.split(secret).join("[redacted]");
    }
    out = out
      .replace(/nevps_(?:ct|wn)_[A-Za-z0-9_-]{8,}/g, "[redacted_token]")
      .replace(/Bearer\s+[A-Za-z0-9._~+/-]{8,}=*/gi, "Bearer [redacted]")
      .replace(
        /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
        "[redacted_private_key]"
      )
      .replace(
        /((?:password|passwd|pass|secret|token|psk|api[_-]?key)\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi,
        "$1[redacted]"
      )
      .replace(
        /([a-z][a-z0-9+.-]*:\/\/)([^\s/@'"`]+):([^\s/@'"`]+)@/gi,
        "$1[redacted]@"
      );
    if (typeof maxLength === "number" && maxLength > 0 && out.length > maxLength) {
      return out.slice(0, maxLength);
    }
    return out;
  };
}
