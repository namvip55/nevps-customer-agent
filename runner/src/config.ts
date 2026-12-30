import { z } from "zod";

const envSchema = z.object({
  NEVPS_API_BASE_URL: z.string().url().default("https://nevps.cloud"),
  CUSTOMER_AGENT_RUNNER_SECRET: z.string().min(16, "CUSTOMER_AGENT_RUNNER_SECRET must be at least 16 chars"),
  RUNNER_ID: z
    .string()
    .regex(/^[A-Za-z0-9._-]{3,80}$/, "RUNNER_ID must match /^[A-Za-z0-9._-]{3,80}$/")
    .default("nevps-runner-1"),
  POLL_INTERVAL_MS: z.coerce.number().int().min(500).max(60000).default(5000),
  ACTIVE_POLL_INTERVAL_MS: z.coerce.number().int().min(500).max(15000).default(2000),
  ACTIVE_BURST_MS: z.coerce.number().int().min(10000).max(600000).default(120000),
  LEASE_SECONDS: z.coerce.number().int().min(30).max(600).default(180),
  HEARTBEAT_INTERVAL_MS: z.coerce.number().int().min(5000).max(120000).default(30000),
  CONCURRENCY: z.coerce.number().int().min(1).max(8).default(2),
  SSH_CONNECT_TIMEOUT_MS: z.coerce.number().int().min(3000).max(60000).default(20000),
  CMD_TIMEOUT_MS: z.coerce.number().int().min(5000).max(600000).default(120000),
  SSH_HOST_KEY_POLICY: z.enum(["tofu", "strict"]).default("tofu"),
});

export type RunnerConfig = z.infer<typeof envSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): RunnerConfig {
  const raw = {
    NEVPS_API_BASE_URL: env.NEVPS_API_BASE_URL?.trim() || "https://nevps.cloud",
    CUSTOMER_AGENT_RUNNER_SECRET: env.CUSTOMER_AGENT_RUNNER_SECRET?.trim() || "",
    RUNNER_ID: env.RUNNER_ID?.trim() || `nevps-runner-${process.pid}`,
    POLL_INTERVAL_MS: env.POLL_INTERVAL_MS,
    ACTIVE_POLL_INTERVAL_MS: env.ACTIVE_POLL_INTERVAL_MS,
    ACTIVE_BURST_MS: env.ACTIVE_BURST_MS,
    LEASE_SECONDS: env.LEASE_SECONDS,
    HEARTBEAT_INTERVAL_MS: env.HEARTBEAT_INTERVAL_MS,
    CONCURRENCY: env.CONCURRENCY,
    SSH_CONNECT_TIMEOUT_MS: env.SSH_CONNECT_TIMEOUT_MS,
    CMD_TIMEOUT_MS: env.CMD_TIMEOUT_MS,
    SSH_HOST_KEY_POLICY: env.SSH_HOST_KEY_POLICY?.trim() || "tofu",
  };
  return envSchema.parse(raw);
}
