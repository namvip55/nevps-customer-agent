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

The deployed control plane stores the artifact, validates ownership and scopes, creates a confirmation-gated job, and returns job status and logs. `confirm_deploy` currently places the job in `queued` with `template-executor-pending`. A separate NeVPS runner still needs to claim queued jobs and execute the allowlisted template steps over the VPS connection before this becomes a fully automatic deploy.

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
