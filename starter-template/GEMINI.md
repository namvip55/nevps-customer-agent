# Antigravity Entrypoint (GEMINI.md)

Xem toàn bộ quy tắc vận hành tại [AGENTS.md](./AGENTS.md).

Các skill chuyên biệt trong workspace này:
- [nevps-setup-mcp](./.agents/skills/nevps-setup-mcp/SKILL.md): Kiểm tra hoặc cài đặt MCP `nevps-customer` vào Antigravity (`~/.gemini/config/mcp_config.json`).
- [nevps-vps-doctor](./.agents/skills/nevps-vps-doctor/SKILL.md): Khám bệnh, tối ưu, cài môi trường 1-click, chạy lệnh tùy ý và cứu hộ nguồn cho VPS.
- [nevps-fleet-deploy](./.agents/skills/nevps-fleet-deploy/SKILL.md): Quy trình chuẩn triển khai 1 VPS hoặc hàng loạt nhiều VPS (Canary → Batch → Rollback).
