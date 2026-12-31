---
name: nevps-setup-mcp
description: >-
  Use this skill when the user asks to install, configure, repair, or verify
  the NeVPS MCP server connection (nevps-customer) in OpenCode, Antigravity,
  Claude Code, or Codex.
---

# Cài đặt & Kiểm tra kết nối MCP NeVPS

## Mục tiêu
Gắn MCP Server `nevps-customer` (`https://nevps-customer-agent-mcp.ripples-in-stream.workers.dev/mcp`) vào ứng dụng AI mà **không ghi đè** các MCP server khác và **không làm lộ Bearer token**.

## Các bước thực hiện
1. **Lấy token an toàn:** Đọc `NEVPS_MCP_TOKEN` từ `.env.local` (nếu chưa có hoặc vẫn là `<DAN_MA_KET_NOI_VAO_DAY>`, hỏi người dùng cung cấp token). Không in toàn bộ token ra khung chat.
2. **Xác định file cấu hình:**
   - **OpenCode (miễn phí, khuyên dùng):** Chỉnh `~/.config/opencode/opencode.json` (Windows: `%USERPROFILE%\.config\opencode\opencode.json`) hoặc `opencode.json` ở thư mục gốc dự án. Bắt buộc đặt `"oauth": false`. Bản v1.x dùng khóa phẳng `mcp["nevps-customer"]` (kèm `"enabled": true`); bản v2+ dùng `mcp.servers["nevps-customer"]` (không thêm `enabled`).
   - **Antigravity:** Ưu tiên `~/.gemini/config/mcp_config.json`. Nếu `~/.gemini/antigravity/mcp_config.json` cũng tồn tại, đồng bộ thêm `nevps-customer` vào cả hai file.
   - **Claude Code:** Chạy `claude mcp add --transport http nevps-customer "https://nevps-customer-agent-mcp.ripples-in-stream.workers.dev/mcp" --header "Authorization: Bearer <TOKEN>"`, hoặc merge vào `.mcp.json` dự án.
   - **Codex:** Chỉnh `~/.codex/config.toml` (hoặc `.codex/config.toml` cấp project khi dự án được trust).
3. **Merge an toàn:** Đọc file cũ trước, chỉ thêm/cập nhật khóa `nevps-customer` (với OpenCode luôn có `"oauth": false`), giữ nguyên các MCP server khác, validate cú pháp JSON/TOML.
4. **Xác nhận kết nối:** Chạy `opencode mcp list` (OpenCode) / nhắc Refresh MCP (Antigravity) / `claude mcp list` (Claude Code) / mở phiên mới (Codex), sau đó gọi thử `list_vps`.
