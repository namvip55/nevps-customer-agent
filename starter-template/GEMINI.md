# Antigravity Entrypoint (GEMINI.md)

Xem toàn bộ quy tắc vận hành tại [AGENTS.md](./AGENTS.md).

Các skill chuyên biệt trong workspace này:
- [nevps-setup-mcp](./.agents/skills/nevps-setup-mcp/SKILL.md): Kiểm tra hoặc cài đặt MCP `nevps-customer` vào Antigravity (`~/.gemini/config/mcp_config.json`).
- [nevps-fleet-deploy](./.agents/skills/nevps-fleet-deploy/SKILL.md): Quy trình chuẩn triển khai 1 VPS hoặc hàng loạt nhiều VPS (Canary → Batch → Rollback).
