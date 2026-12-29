# NeVPS Customer Agent Runner

Standalone Linux SSH template executor daemon. It polls queued deploy/rollback jobs from `https://nevps.cloud/api/customer-agent/runner/*`, streams artifacts from Cloudflare R2 to a temporary directory, deploys via allowlisted steps over SSH/SFTP, performs atomic symlink flips and health checks, auto-rolls back on post-switch failures, and masks secrets in all logs.

## Security Boundaries
- Never accepts arbitrary shell commands from customers or MCP clients.
- Runs on a dedicated Linux host managed by NeVPS (not inside Cloudflare Workers).
- Authenticates to NeVPS using `CUSTOMER_AGENT_RUNNER_SECRET` + `x-nevps-runner-id`.
- Validates ZIP archives for Zip Slip (`..`, leading `/`, `\`, drive letters) before extraction.
- Redacts SSH passwords, bearer tokens, `nevps_ct_*` tokens, and private keys before uploading logs.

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
