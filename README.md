# NeVPS Customer Agent MCP

Remote MCP server for **OpenCode (recommended, free)**, Antigravity, Claude Code and Codex. It lets a customer list their VPS, upload an artifact, plan a template/playbook/exec deployment, confirm the change, and query a durable job.

## MCP endpoint

After deployment, configure the client with `https://<worker-host>/mcp` and the customer API token. The token is sent as `Authorization: Bearer ...` on each request.

## Tools (14 MCP tools)

- `list_vps`
- `list_templates`
- `list_playbooks`
- `diagnose_vps`
- `plan_playbook`
- `plan_exec`
- `vps_power_action`
- `upload_artifact`
- `plan_deploy`
- `confirm_deploy`
- `deployment_status`
- `deployment_logs`
- `cancel_job`
- `rollback_deploy`

Deploy, playbooks, custom exec, rollback, and power actions remain confirmation-gated (except read-only `diagnose_vps`). `plan_exec` lets customers configure and repair their own VPS freely while blocking prohibited mining/DDoS/port-scan tools on shared NAT infrastructure.

## Current MVP boundary

The control plane stores artifacts, validates ownership/scopes, creates confirmation-gated deploy/ops jobs, and returns durable status and logs. `confirm_deploy` queues jobs for the standalone Linux SSH runner ([`runner/`](runner/README.md)) or the Windows Outbound Agent (`v0.2.1`).

The runner polls queued Linux jobs (deploy, rollback, and `ops` playbook/exec), streams artifacts from R2, validates ZIP safety (Zip Slip + symlink check), performs atomic symlink flips, runs health checks, auto-rolls back on failure, and masks secrets in logs.

For **Windows NAT VPS (Windows Server 2012–2022)**, use `game-zip-windows` / `tool-exe-windows` or ops playbooks/exec. Customers install/upgrade the outbound Windows Agent (`C:\NeVPS-Agent\agent.ps1` `v0.2.1`) with a 1-line PowerShell command copied from `https://nevps.cloud/customer-agent`.

## Multi-VPS Starter Template

Developers can clone [`starter-template/`](starter-template/README.md) as a clean workspace for **OpenCode (recommended, free)**, Antigravity, Claude Code, or Codex (includes `AGENTS.md`, `GEMINI.md`, `CLAUDE.md`, `opencode.example.json`, `.agents/skills/`, `fleet/vps-fleet.example.json`, and large-file upload scripts without any real token). Customers on the web can also download a personalized `nevps-workspace.zip` (20 files) directly from `https://nevps.cloud/customer-agent`.

## Client examples

**OpenCode (recommended, free — `~/.config/opencode/opencode.json` or project `opencode.json`):**

```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "nevps-customer": {
      "type": "remote",
      "url": "https://<worker-host>/mcp",
      "enabled": true,
      "oauth": false,
      "headers": {"Authorization": "Bearer <customer-token>"}
    }
  }
}
```

**Standard `mcpServers` (Antigravity / Claude Code):**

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

## Related NeVPS Ecosystem Docs
- Agent entrypoint: [AGENTS.md](AGENTS.md)
- Full 6-repo ecosystem map: `../Đại lý VPS- vps1k.net/docs/13-HE-SINH-THAI-VA-LIEN-KET-DU-AN.md`
- Control plane, security & runner spec: `../Đại lý VPS- vps1k.net/docs/11-CUSTOMER-AGENT-MCP-VA-RUNNER.md`
