Thả file cần cài lên VPS vào thư mục này:
- Game / ứng dụng Windows: .zip, .exe, .bat, .ps1
- Game / script Ubuntu Linux: .zip, .sh

Lưu ý giới hạn dung lượng:
- File <= 20 MB: AI gửi trực tiếp qua MCP (bỏ trống vpsOrderId nếu muốn cài lên nhiều VPS).
- File 20 MB - 80 MB: AI tự gọi scripts/upload-large.ps1 (Windows) hoặc scripts/upload-large.sh (Linux/macOS).

Các file trong thư mục này đã được chặn trong .gitignore để tránh push nhầm lên Git.
