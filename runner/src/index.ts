import { loadConfig } from "./config.js";
import { HttpControlPlaneClient } from "./control-plane-client.js";
import { runClaimedJob } from "./executor.js";
import { computeNextPollDelayMs } from "./polling.js";

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main() {
  const once = process.argv.includes("--once");
  const config = loadConfig();
  const client = new HttpControlPlaneClient(
    config.NEVPS_API_BASE_URL,
    config.CUSTOMER_AGENT_RUNNER_SECRET,
    config.RUNNER_ID,
    config.LEASE_SECONDS
  );

  let stopping = false;
  const activeJobs = new Set<Promise<void>>();
  let errorStreak = 0;
  let activeUntilMs = 0;

  const bumpActiveBurst = () => {
    activeUntilMs = Math.max(activeUntilMs, Date.now() + config.ACTIVE_BURST_MS);
  };

  const stop = (signal: string) => {
    if (stopping) return;
    stopping = true;
    console.log(`[runner] Received ${signal}, draining ${activeJobs.size} active job(s)...`);
  };

  process.on("SIGINT", () => stop("SIGINT"));
  process.on("SIGTERM", () => stop("SIGTERM"));

  console.log(
    `[runner] Started runnerId=${config.RUNNER_ID} target=${config.NEVPS_API_BASE_URL} concurrency=${config.CONCURRENCY} poll=${config.ACTIVE_POLL_INTERVAL_MS}ms/${config.POLL_INTERVAL_MS}ms once=${once}`
  );

  while (!stopping) {
    if (activeJobs.size >= config.CONCURRENCY) {
      await Promise.race(activeJobs);
      continue;
    }

    let claimed = null;
    try {
      claimed = await client.claimJob();
      errorStreak = 0;
    } catch (err) {
      errorStreak += 1;
      const waitMs = Math.min(30000, config.POLL_INTERVAL_MS * Math.pow(2, Math.min(errorStreak, 4)));
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`[runner] Claim error (${errorStreak}): ${msg}. Retrying in ${waitMs}ms.`);
      if (once) break;
      await sleep(waitMs);
      continue;
    }

    if (!claimed) {
      if (once) break;
      const delayMs = computeNextPollDelayMs({
        nowMs: Date.now(),
        activeUntilMs,
        activePollMs: config.ACTIVE_POLL_INTERVAL_MS,
        idlePollMs: config.POLL_INTERVAL_MS,
      });
      await sleep(delayMs);
      continue;
    }

    bumpActiveBurst();
    const jobPromise = runClaimedJob({
      job: claimed,
      client,
      runnerSecret: config.CUSTOMER_AGENT_RUNNER_SECRET,
      heartbeatIntervalMs: config.HEARTBEAT_INTERVAL_MS,
      sshConnectTimeoutMs: config.SSH_CONNECT_TIMEOUT_MS,
      cmdTimeoutMs: config.CMD_TIMEOUT_MS,
      hostKeyPolicy: config.SSH_HOST_KEY_POLICY,
    })
      .then(({ status }) => {
        console.log(`[runner] Finished job=${claimed.id} action=${claimed.action} status=${status}`);
      })
      .catch((err) => {
        const msg = err instanceof Error ? err.message : String(err);
        console.error(`[runner] Unexpected error for job=${claimed.id}: ${msg}`);
      })
      .finally(() => {
        bumpActiveBurst();
        activeJobs.delete(jobPromise);
      });

    activeJobs.add(jobPromise);
    if (once) {
      await jobPromise;
      break;
    }
  }

  await Promise.allSettled(activeJobs);
  console.log("[runner] Stopped cleanly.");
}

void main().catch((err) => {
  console.error("[runner] Fatal startup error:", err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
