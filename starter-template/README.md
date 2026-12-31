# NeVPS AI Workspace (Starter Template)

Thư mục mẫu sạch để lập trình viên và khách hàng mở trực tiếp bằng **OpenCode (miễn phí, khuyên dùng)**, **Antigravity**, **Claude Code** hoặc **Codex** khi quản lý 1 hoặc nhiều VPS NeVPS qua MCP Server `nevps-customer`.

> Khách hàng trên web có thể tải bản `.zip` đã điền sẵn danh sách VPS tại `https://nevps.cloud/customer-agent`.

## Bắt đầu nhanh (3 bước)
1. Sao chép các file mẫu thành cấu hình riêng (đã được chặn sẵn trong `.gitignore`):
   - `opencode.example.json` → `opencode.json` (OpenCode — khuyên dùng, miễn phí)
   - `.mcp.example.json` → `.mcp.json` (Claude Code)
   - `.codex/config.example.toml` → `.codex/config.toml` (Codex)
   - `.env.example` → `.env.local` (script upload file lớn 20–80MB)
   - `fleet/vps-fleet.example.json` → `fleet/vps-fleet.json` (danh sách & nhóm VPS)
2. Thả file cần cài (`.zip`, `.exe`, `.bat`, `.ps1`, `.sh`) vào `artifacts/`.
3. Mở thư mục này bằng AI và nhắn yêu cầu (AI tự đọc `AGENTS.md` và `.agents/skills/`).

## Ví dụ câu nhắn cho AI
- *"Dùng skill nevps-setup-mcp để cài kết nối MCP nevps-customer giúp tôi."*
- *"VPS của tôi đang lag / đầy ổ đĩa / mất mạng — khám bệnh và tối ưu giúp tôi."*
- *"Mới mua VPS, setup môi trường treo game Windows (hoặc bot Python/Node trên Ubuntu) giúp tôi."*
- *"Cài Google Chrome / Docker / chạy lệnh kiểm tra hoặc sửa lỗi bất kỳ trên VPS #12345."*
- *"Cài file `artifacts/app.zip` lên nhóm VPS game: thử 1 máy trước cho ổn rồi mới cài hàng loạt phần còn lại."*
- *"Xem `deploy-history.md` và quay lại bản ổn định trước cho VPS nhóm game."*
