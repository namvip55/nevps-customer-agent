---
name: nevps-fleet-deploy
description: >-
  Use this skill when deploying, verifying, updating, or rolling back games
  or tools on one or multiple NeVPS servers (Windows or Ubuntu/Linux).
---

# Runbook Triển Khai 1 & Nhiều VPS (Multi-VPS Fleet)

## Bước 1: Kiểm tra cụm máy & chọn mục tiêu
1. Đọc `fleet/vps-fleet.json` (nếu có) để lọc VPS theo `group` (`game`, `tool`, `prod`, `windows`, `linux`, `all`).
2. Gọi `list_vps` và `list_templates`.
3. Kiểm tra `os_family` và `windows_agent.online` đối với VPS Windows.

## Bước 2: Upload Artifact 1 lần (dùng chung cho N VPS)
- File **≤ 20 MB**: gọi `upload_artifact`, **bỏ trống `vpsOrderId`** khi deploy nhiều VPS.
- File **20–80 MB**:
  - Windows PowerShell: `powershell -ExecutionPolicy Bypass -File .\scripts\upload-large.ps1 -FilePath "artifacts\<ten-file>"`
  - Linux / macOS: `bash ./scripts/upload-large.sh "artifacts/<ten-file>"`

## Bước 3: Canary (1 máy trước)
Khi triển khai **≥ 2 VPS**, chạy thử 1 máy trước với `idempotencyKey` riêng (`^[A-Za-z0-9._-]{8,64}$`), xác nhận rõ ràng trước `confirm_deploy` (hoặc gửi `approval_url` ở chế độ `web`), theo dõi `deployment_status` và `deployment_logs` đến khi `succeeded`.

## Bước 4: Batch (hàng loạt phần còn lại)
1. Gọi `plan_deploy` cho từng VPS còn lại (mỗi VPS **1 `idempotencyKey` riêng**, dùng chung `artifactId`).
2. Trình bày bảng ma trận để người dùng xác nhận 1 lần (hoặc nhắc bấm **Đồng ý tất cả** trên `https://nevps.cloud/customer-agent` ở chế độ `web`).
3. Theo dõi từng job đến khi hoàn tất và báo bảng kết quả cuối.

## Bước 5: Ghi vết & Rollback
Ghi `jobId` vào `deploy-history.md`. Khi cần quay lại bản cũ, tra `jobId`, gọi `rollback_deploy(jobId)`, hỏi xác nhận rõ ràng trước `confirm_deploy`.
