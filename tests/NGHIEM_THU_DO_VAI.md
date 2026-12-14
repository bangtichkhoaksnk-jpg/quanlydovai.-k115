# Nghiệm thu tối ưu quản lý đồ vải

Mốc so sánh là `e254c7a`. Chỉ bật `LINEN_LIVE_V1=on` ở phía máy chủ khi đã đối chiếu trên đúng dự án. Mọi số dưới đây là dữ liệu giả lập.

## Phạm vi

- Tổng quan, cấp phát, thu gom, kho và kiểm kê dùng chung một lần đọc trong phiên. PostgreSQL tính các khoản mượn dương sau lần ra viện đã xác nhận gần nhất. Thứ tự mặt hàng dựa trên thứ tự phiếu và dòng như trước.
- Sau khi cấp hoặc thu, ứng dụng đọc lại bệnh nhân đang điều trị, số đang mượn, tồn và số liệu ngày. Danh mục được dùng lại tối đa 20 giây trong phiên. Không lưu hồ sơ xuống bộ nhớ lâu dài trên máy nhân viên.
- Sổ giao dịch và lịch sử kiểm kê tải từng trang 100 dòng. Tổng báo cáo dùng toàn bộ phạm vi ngày. Khi đọc được ít dòng hơn yêu cầu, ứng dụng đọc tiếp hoặc báo thiếu dữ liệu.
- Mỗi lần cấp phát hoặc thu gom được ghi trong một giao dịch với quyền nhân viên đăng nhập. Cấp thêm nối vào phiếu hiện tại. Cấp đột xuất chỉ trừ kho. Thu thiếu vẫn ghi nhận mất theo quy tắc cũ, kể cả khi chưa ra viện. Chỉ số đã trả làm giảm số còn mượn.
- Khi nhân viên khác vừa ghi phiếu thu, số lượng hay đợt điều trị đã thay đổi, người dùng làm mới và đối chiếu lại. Ứng dụng không tự gửi lại lệnh ghi khi mất kết nối.

## Kết quả cục bộ

Đã kiểm tra PostgreSQL 17.12 với 2.104 bệnh nhân đang điều trị và 4.205 cặp bệnh nhân–mặt hàng còn mượn. Đã đối chiếu từng cặp bằng hàm JavaScript cũ và truy vấn mới. Lịch sử giả lập gồm cấp thêm, tái nhập, trả một phần, trả 0, cấp đột xuất và hai nhân viên nhập đồng thời.

| Chỉ số | Trước | Sau |
| --- | ---: | ---: |
| Tồn | 1.401 | 1.401 |
| Đang mượn | 29.502 | 29.502 |
| Đã thu trong ngày thử | 8.413 | 8.413 |
| Mất trong ngày thử | 11 | 11 |

Thử cố tình tăng số đã thu lên một đơn vị làm đối chiếu thất bại. Thử lỗi ghi sau khi trừ kho và sau khi tạo phiếu thu đều hoàn tác toàn bộ giao dịch. Đã thử đăng nhập, chuyển 9 mục, ra viện đủ đồ và xem trang cuối của sổ kho, kiểm kê trên bản dựng cục bộ với API giả lập.

## Kiểm tra trước phát hành

1. Chạy `npm ci`, `npm run typecheck`, `npm run build`, `node tests/dashboard-data.mjs`, `node tests/view-source.cjs`, `node tests/guard-writes.cjs` và `node tests/loan-summary.cjs`.
2. Thử `node tests/postgres-linen.cjs` với Node 24, gói thử nghiệm `pg@8.16.3` và cụm PostgreSQL mới, dùng một lần trên 127.0.0.1. Cung cấp PGPORT, PGUSER, PGPASSWORD và LINEN_DISPOSABLE_DB=yes trong môi trường thử nghiệm. Bài thử tạo và gỡ cơ sở dữ liệu tạm cùng các vai trò giả lập. Tuyệt đối không dùng trên cơ sở dữ liệu vận hành.
3. Kiểm tra kiểu cột, quyền, chính sách RLS, hàm `apply_stock_transaction` và chỉ mục trên dự án đích. Kiểm tra các ngày giờ trống ở hồ sơ tái nhập, số lượng lẻ và dòng thiếu liên kết trước khi xác nhận kết quả tương đương.
4. Chạy thử hai migration mới và `tests/reconcile-live.sql` trong một giao dịch kiểm tra rồi ROLLBACK. Xác nhận cả bốn dòng có `all_passed=true`, `differences=0`. Đối chiếu ngày hiện tại và các ngày có phát sinh. Kiểm tra tổng số dòng và tổng số lượng toàn lịch sử thu, mất trước và sau bằng cùng một ảnh chụp dữ liệu. Không sao chép thông tin bệnh nhân vào nhật ký hoặc kho mã.
5. Khi các bước trên đạt, áp dụng hai migration theo thứ tự, đối chiếu lại, bật biến phía máy chủ và phát hành. Kiểm tra lại phân quyền, dữ liệu và thời gian tải trên phiên đăng nhập hợp lệ. Không nhập phiếu thử vào dữ liệu vận hành.
6. Khi cần quay lại, dùng bản triển khai ổn định trước đó. Giữ nguyên các phiếu phát sinh, không khôi phục bảng cũ đè lên dữ liệu mới. Nếu chỉ tắt `LINEN_LIVE_V1`, ứng dụng dùng lại phép tính và đường ghi cũ sau khi triển khai lại.

Nhánh thử đã tắt tự động triển khai Vercel riêng cho tên nhánh này. Trạng thái đối chiếu dữ liệu vận hành và thời gian thực tế sau phát hành cần xác nhận riêng.

## Kiểm thử truyền dữ liệu và báo cáo trên bản kế tiếp

So sánh với bản `43caba0`. Giao dịch ghi vẫn dùng hai hàm cấp và thu đã kiểm thử ở trên. Vùng mặc định của Vercel là Tokyo để gần dự án Supabase tại cùng khu vực.

- `LINEN_LIVE_V1=on` giữ cách tính đang vận hành. `LINEN_DELTA_V2=on` bật cách truyền mới sau khi cài migration `linen_transfer_v2`. Biến này dùng trên máy chủ. Khi tắt và triển khai lại, ứng dụng dùng cách truyền của bản trước.
- Khi kiểm tra phiên, máy chủ đối chiếu người dùng qua Supabase Auth và hồ sơ hoạt động của chính người đó theo RLS. Chỉ máy chủ được gọi hàm tổng hợp dữ liệu. API báo cáo kiểm tra quyền ADMIN. Ứng dụng cũ vẫn nhận định dạng cũ.
- Dữ liệu trong phiên được chia thành 64 nhóm không giới hạn số dòng, cộng thêm kho và danh mục. Sau khi lưu, trình duyệt chỉ gửi mã kiểm tra SHA-256. Máy chủ đối chiếu lại toàn bộ nhóm với cùng một ảnh chụp cơ sở dữ liệu. Nhóm đã đổi được thay toàn bộ, kể cả khi có người ra viện. Bản trả về không hợp lệ sẽ bị từ chối. Không lưu hồ sơ vào bộ nhớ bền vững của trình duyệt.
- Chạy các bài thử cũ, thêm `node tests/session-delta.cjs` và chạy lại `tests/postgres-linen.cjs` trên PostgreSQL dùng một lần. Bộ thử đối chiếu toàn bộ từng dòng, thứ tự, kho, báo cáo, sửa đồng thời, thay danh mục, sai mã kiểm tra, phiên đã hết hạn và tài khoản bị khóa.
- Chạy `tests/reconcile-transfer.sql`, `tests/reconcile-report.sql` và `tests/reconcile-live.sql` bằng quyền chủ cơ sở dữ liệu trên đúng dự án. Tất cả cột kết thúc bằng `_match` phải đúng, các cột `differences` bằng 0. Báo cáo dùng đường cũ khi có số lượng lẻ để giữ nguyên thứ tự làm tròn. Đối chiếu số lượng và mã kiểm tra của dữ liệu lịch sử trước và sau phát hành.
- Xác minh đăng nhập, tổng quan, chuyển 9 mục, ra viện, đồng bộ danh sách và xem trang cuối sổ kho, lịch sử kiểm kê bằng dữ liệu thử. Không tạo phiếu thử trên hệ thống thật. So sánh thời gian xác thực và đọc với cùng nhóm yêu cầu từ nhật ký ứng dụng. Số byte JSON tại cơ sở dữ liệu không phải số byte đã nén trên đường truyền.
