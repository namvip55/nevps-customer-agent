# NeVPS Customer Agent Runner

Standalone Linux SSH executor daemon. It polls queued deploy/rollback and `ops` (27 playbooks + confirmation-gated `plan_exec`) jobs from `https://nevps.cloud/api/customer-agent/runner/*` using Adaptive Polling (`2s` active burst / `5s` idle), streams artifacts from Cloudflare R2 to a temporary directory, performs atomic symlink flips and health checks, auto-rolls back on post-switch failures, and masks secrets across the entire output.

Live production runs as systemd service `nevps-customer-agent-runner.service` on NeVPS Linux VPS `#36083` (`vps-621-6nwhdrtx`). Do not disturb co-located PM2 bots (`fb-bot`, `fb-tunnel`, `zalo-personal-ai`) when maintaining the runner.

## Security & Reliability Boundaries
- Only executes jobs authorized and ownership-verified by the NeVPS control plane (confirmation-gated per `approval_mode` + NAT abuse guardrail blocking mining/DDoS/port-scan tools).
- Runs on a dedicated Linux host managed by NeVPS (not inside Cloudflare Workers).
- Authenticates to NeVPS using `CUSTOMER_AGENT_RUNNER_SECRET` + `x-nevps-runner-id`.
- Preflights `bash`, `base64`, and `setsid`; isolates commands in a `setsid` process group with PID file and `AbortSignal` (`TERM` → `KILL`) on cancel/timeout.
- Pins SSH host keys (TOFU / strict), validates ZIP archives for Zip Slip and symlinks before extraction.
- Redacts SSH passwords, bearer tokens, `nevps_ct_*`/`nevps_wn_*` tokens, URL credentials, and private keys, and reports `stdout_truncated` / `stderr_truncated` flags.

## Run with Docker Compose
1. Copy `.env.example` to `.env` and fill in `CUSTOMER_AGENT_RUNNER_SECRET` (must match the secret set on the `nevps.cloud` Cloudflare Worker).
2. Run:
   ```bash
   docker compose up -d --build
   ```
3. Check logs:
   ```bash
   docker compose logs -f nevps-runner
   ```

## Local Development & Tests
```bash
npm install
npm run build
npm test
```
