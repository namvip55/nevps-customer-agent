# AGENTS.md — `nevps-customer-agent` (MCP Worker, Linux Runner & Starter Template)

Repo đồng hành của NeVPS (`nevps.cloud`) cung cấp lớp thực thi AI MCP cho khách hàng trên cả **Ubuntu/Linux** và **Windows Server 2012–2022**.

## Cấu trúc 3 phân hệ
- `src/` — **Cloudflare Worker Remote MCP** (`nevps-customer-agent-mcp`, v0.4.2, 14 tool) gọi về Control Plane `https://nevps.cloud/api/customer-agent/*` (Bearer `nevps_ct_...`).
- `runner/` — **Standalone Linux SSH Runner** chạy live bằng systemd `nevps-customer-agent-runner.service` trên VPS `#36083` (`vps-621-6nwhdrtx`). Xem [runner/README.md](runner/README.md).
- `starter-template/` — **Workspace mẫu sạch** (OpenCode mặc định miễn phí kèm `"oauth": false`, Antigravity, Claude Code, Codex). Xem [starter-template/README.md](starter-template/README.md).

## Liên kết & Đồng bộ bắt buộc
- **Bản đồ 6 repo liên kết:** `../Đại lý VPS- vps1k.net/docs/13-HE-SINH-THAI-VA-LIEN-KET-DU-AN.md`
- **Kiến trúc & API chi tiết:** `../Đại lý VPS- vps1k.net/docs/11-CUSTOMER-AGENT-MCP-VA-RUNNER.md`
- **Ràng buộc chống drift tự động:** `starter-template/.agents/skills/nevps-vps-doctor/SKILL.md` **phải khớp từng byte** với `src/lib/customer-agent/workspace-template.ts` trong `../Đại lý VPS- vps1k.net/`. Sau khi sửa, chạy `node --test tests/44-customer-agent-workspace-template.test.mjs` ở repo chính.
- **Đối chiếu Admin toolkit:** 27 playbook khách hàng liên kết với 29 playbook tại `../nevps-vps-ops/`.

## Quy tắc an toàn
1. Không commit token, `CUSTOMER_AGENT_RUNNER_SECRET`, `.env`, `opencode.json`, `.mcp.json`, hoặc `.codex/config.toml`.
2. Trên VPS `#36083`, `nevps-customer-agent-runner.service` chạy chung với PM2 `fb-bot`/`fb-tunnel` (`../facebook-auto-reply/`) và `zalo-personal-ai` (`../Bot-Member-Zalo/personal-bot/`) — chỉ restart đúng service mình phụ trách.
3. Không bao giờ bật `ufw enable` hoặc đổi cổng SSH `22` trên VPS Linux NAT.
