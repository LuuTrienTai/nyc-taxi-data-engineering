# NYC Taxi Analytics Platform

Pipeline batch theo tháng cho NYC Yellow Taxi, Taxi Zone Lookup và Open-Meteo. Chạy bằng Docker Compose trên Mac hoặc Windows. Website truy vấn PostgreSQL qua API đọc. Dashboard so sánh pickup/drop-off, lọc khoảng ngày, nhóm weekday/weekend và phân tích demand theo nhiệt độ, lượng mưa, fare, distance, duration.

- **Bronze** lưu các file nguồn gốc (TLC Parquet, Taxi Zone Lookup CSV, Open-Meteo JSON/Parquet) và audit metadata kích thước/số dòng.
- **Silver** đọc Parquet theo batch, chuẩn hóa, kiểm tra, nối khóa zone/date/weather và tạo mã chuyến MD5. Website hiển thị mẫu trước và sau xử lý.
- **Quarantine** lưu bản ghi bị loại, số dòng nguồn và lý do.
- **Gold** có `fact_trip` phân vùng theo tháng, `dim_date`, `dim_zone`, `dim_weather` và ba marts đúng tên trên slide, kèm trang **Gold Star Schema** tương tác.
- **Phân quyền 3 vai trò (RBAC)** qua trang `/login`:
  - **Transportation Analyst** (`transport` / `transport123`): `/transport/overview`, `/transport/spatial`, `/transport/weather`.
  - **Business Analyst** (`business` / `business123`): `/business/overview`, `/business/zones`, `/business/pricing`.
  - **Data Engineer (DE)** (`de` / `de123`): `/de/pipeline`, `/de/quality`, `/de/warehouse`.
- **Airflow** chạy theo lịch tháng hoặc chạy bù một tháng được chọn. **dbt** cung cấp SQL mô hình mart và kiểm thử warehouse.

## Chạy dữ liệu thật

Mở Docker Desktop, giải nén ZIP và mở Terminal trong thư mục có `compose.yaml`. Nếu cổng web 8501 đã được dùng, đổi `WEB_PORT` trong `.env`. PostgreSQL chỉ truy cập qua mạng Docker nội bộ.

```bash
cp .env.example .env
docker compose up -d --build dashboard
docker compose run --rm runner python -m src.pipeline --month 2025-01
docker compose run --rm runner python -m src.verify --month 2025-01
```

Mở [NYC Taxi Analytics](http://localhost:8501), chọn **2025-01**. Chạy thêm `2025-02` và `2025-03` bằng cùng lệnh pipeline để đạt phạm vi ba tháng theo slide. Khởi động Airflow là tùy chọn cho đường chạy CLI.

## Kiểm thử và tài liệu

```bash
docker compose run --rm runner python -m pytest -q
docker compose run --rm runner dbt build --project-dir dbt --profiles-dir dbt
```

- [Đối chiếu từng slide và thiết kế dữ liệu](docs/ARCHITECTURE.md)
- [Kết quả kiểm thử và cách tái lập](docs/VALIDATION.md)

## Dừng dự án

Dừng các container đang chạy (giữ nguyên dữ liệu trong volumes):

```bash
# Khi chạy dashboard / CLI
docker compose down

# Khi đã bật Airflow
docker compose -f compose.yaml -f compose.airflow.yaml --profile airflow down
```

Nếu muốn dừng và xóa luôn toàn bộ dữ liệu trong volumes (PostgreSQL, Bronze/Silver data) để chạy lại từ đầu, thêm cờ `-v`:

```bash
docker compose down -v
```
