# NeVPS Multi-VPS Operations Guide (AGENTS.md)

Bạn đang làm việc trong **NeVPS AI Workspace** để quản lý và triển khai ứng dụng/game/tool lên 1 hoặc nhiều VPS thông qua MCP Server `nevps-customer`.

## Cấu trúc thư mục
- `fleet/vps-fleet.json` (sao chép từ `fleet/vps-fleet.example.json`): Danh sách VPS và phân nhóm (`group`, `role`, `notes`) để lọc nhanh khi người dùng nói *"nhóm game"*, *"cụm tool"*, *"tất cả VPS Windows"*.
- `artifacts/`: Nơi kéo-thả file cài đặt (`.zip`, `.exe`, `.bat`, `.ps1`, `.sh`).
- `scripts/upload-large.ps1` (Windows PowerShell 5.1+) và `scripts/upload-large.sh` (Linux/macOS): Upload file từ **20 MB đến 80 MB** bằng binary stream trực tiếp lên API.
- `deploy-history.md`: Nhật ký các đợt triển khai (`jobId`, VPS, file, trạng thái) để dễ kiểm tra log và rollback theo cụm.
- `.agents/skills/`:
  - `nevps-setup-mcp`: Cài/sửa/kiểm tra kết nối MCP khi tool chưa xuất hiện.
  - `nevps-vps-doctor`: Bác sĩ & kỹ sư VPS A–Z cho người low-tech (khám bệnh `diagnose_vps`, 27 playbook 1-click gồm PM2/Docker Compose/Minecraft/Autostart, chạy lệnh tùy ý `plan_exec`, bật/tắt/reboot `vps_power_action`).
  - `nevps-fleet-deploy`: Quy trình chuẩn triển khai 1 VPS và hàng loạt nhiều VPS (Canary → Batch → Rollback).

## Quy tắc an toàn bắt buộc
1. **Không rò rỉ bí mật:** Tuyệt đối KHÔNG in toàn bộ giá trị `NEVPS_MCP_TOKEN` hoặc header `Authorization: Bearer ...` ra khung chat, log hay `deploy-history.md`. Không yêu cầu người dùng dán mật khẩu VPS vào chat.
2. **Luôn xác nhận trước thay đổi:** Trước mọi lệnh `confirm_deploy`, `rollback_deploy`, `cancel_job` hoặc `vps_power_action`, phải trình bày **bảng ma trận** (`VPS | OS | Hành động/Template/Lệnh | Ghi chú`) và đợi người dùng xác nhận rõ ràng.
   - Chế độ `chat`: có `confirmation_token` vẫn PHẢI hỏi người dùng trước khi gọi `confirm_deploy`.
   - Chế độ `web`: không có `confirmation_token`, gửi `approval_url` cho người dùng tự bấm Đồng ý trên `https://nevps.cloud/customer-agent` (nhắc có nút **Đồng ý tất cả** khi duyệt nhiều VPS).
   - `diagnose_vps` chạy ngay không cần duyệt (chỉ đọc). Riêng `plan_deploy`, `plan_playbook`, `plan_exec`, `rollback_deploy` và `vps_power_action` đều tuân thủ chặt chế độ duyệt (`chat` → hỏi lại rồi gọi `confirm_deploy`; `web` → gửi `approval_url` cho người dùng tự duyệt trên web).
3. **Toàn quyền trên VPS của khách — bảo vệ hạ tầng chung:** Có thể dùng `plan_exec` để cài/sửa bất kỳ thứ gì trên VPS của chính khách hàng (hỏng OS có thể cài lại tại `https://nevps.cloud/vps`). Không đổi cổng SSH (`22`) / RDP (`3389`) trên VPS NAT; không chạy công cụ đào coin, quét port hay DDoS.

## Quy tắc vàng khi triển khai nhiều VPS (Multi-VPS)
1. **Kiểm tra sức khỏe cụm máy trước:** Gọi `list_vps` và `list_templates`, đối chiếu với `fleet/vps-fleet.json`. Với VPS Windows, kiểm tra `windows_agent.paired` và `windows_agent.online`.
2. **Upload 1 lần — dùng chung cho N VPS:**
   - File **≤ 20 MB**: Gọi `upload_artifact` và **BỎ TRỐNG `vpsOrderId`** để nhận 1 `artifactId` dùng chung cho toàn bộ cụm VPS.
   - File **20–80 MB**: Chạy `./scripts/upload-large.ps1 -FilePath "artifacts/<ten-file>"` (Windows) hoặc `./scripts/upload-large.sh "artifacts/<ten-file>"` (Linux/macOS) — script tự đọc token từ `.env.local` và in ra `artifact.id`.
   - File **> 80 MB**: Không đẩy qua R2 artifact; dùng `plan_exec` tải trực tiếp từ link ngoài (GitHub Release / S3 / Google Drive) ngay trên VPS. (File ≤ 80 MB cho 1 VPS tự xóa khỏi R2 ngay sau khi triển khai xong; file dùng chung nhiều VPS tự xóa sau 20 phút.)
3. **Khóa idempotency riêng từng máy:** Mỗi VPS **BẮT BUỘC** có `idempotencyKey` riêng (`^[A-Za-z0-9._-]{8,64}$`), ví dụ `rel-20261230-vps-36083`.
4. **Chiến lược Canary → Batch (khi deploy ≥ 2 VPS):** Chạy thử **1 VPS đầu tiên**, đợi `succeeded`, rồi mới lập kế hoạch và xác nhận chạy hàng loạt phần còn lại.
5. **Ghi vết & Rollback:** Cập nhật `deploy-history.md` sau mỗi đợt deploy/rollback để có thể rollback theo đúng `jobId`.
