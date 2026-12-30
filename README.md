# NeVPS Customer Agent MCP

Remote MCP server for Claude Code, Antigravity and Codex. It lets a customer list their VPS, upload an artifact, plan a template deployment, confirm the change, and query a durable job.

## MCP endpoint

After deployment, configure the client with `https://<worker-host>/mcp` and the customer API token. The token is sent as `Authorization: Bearer ...` on each request.

## Tools

- `list_vps`
- `list_templates`
- `upload_artifact`
- `plan_deploy`
- `confirm_deploy`
- `deployment_status`
- `deployment_logs`
- `cancel_job`
- `rollback_deploy`

Deploy, rollback, restart and stop remain confirmation-gated. The server never accepts arbitrary shell commands. Templates define the allowlisted actions and health checks.

## Current MVP boundary

The control plane stores the artifact, validates ownership and scopes, creates a confirmation-gated job, and returns job status and logs. `confirm_deploy` queues the job for the standalone Linux SSH template executor in [`runner/`](runner/README.md).

The runner polls queued Linux jobs, streams artifacts from R2, validates ZIP safety (Zip Slip check), uploads via SFTP, performs atomic release symlink flips, runs health checks, auto-rolls back on post-switch failure, and masks secrets in logs. See [`runner/README.md`](runner/README.md) to run it.

For **Windows NAT VPS (Windows Server 2012–2022)**, use approved templates `game-zip-windows` and `tool-exe-windows`. Customers install the lightweight outbound Windows Agent (`C:\NeVPS-Agent\agent.ps1`) with a 1-line PowerShell command copied from `https://nevps.cloud/customer-agent`.

## Multi-VPS Starter Template

Developers can clone [`starter-template/`](starter-template/README.md) as a clean workspace for Antigravity, Claude Code, or Codex (includes `AGENTS.md`, `GEMINI.md`, `CLAUDE.md`, `.agents/skills/`, `fleet/vps-fleet.example.json`, and large-file upload scripts without any real token). Customers on the web can also download a personalized `nevps-workspace.zip` directly from `https://nevps.cloud/customer-agent`.

## Client examples

```json
{
  "mcpServers": {
    "nevps-customer": {
      "url": "https://<worker-host>/mcp",
      "headers": {"Authorization": "Bearer <customer-token>"}
    }
  }
}
```

Create the token in NeVPS. Never commit it or put it in a prompt.
