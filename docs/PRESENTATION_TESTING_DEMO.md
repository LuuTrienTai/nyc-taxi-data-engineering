# Testing Presentation Guide & Live Demo Runbook

**Presenter:** Phuong Quang (Testing & Verification)  
**Target:** Prove end-to-end project reliability, data quality, performance, and security live to the professor (~5 minutes).  
**Companion Report:** [`report/testing_report.tex`](../report/testing_report.tex) (ready for Overleaf).

---

## 1. Pre-Presentation Checklist (Run 5 Minutes Before Presenting)

```powershell
# 1. Confirm Docker stack is up (postgres + dashboard healthy)
docker compose up -d
docker compose ps

# 2. Confirm 2025-01 data is loaded and reconciled
docker compose run --rm runner python -m src.verify --month 2025-01
```

Have two windows ready side-by-side:
1. **Terminal** (in `e:\nyc-taxi-data-engineering`)
2. **Browser** opened to `http://localhost:8501/login`

---

## 2. Five-Minute Live Demo Script ("Chứng minh cho cô")

### Step 1 — Automated Unit, Contract & HTTP RBAC Suite (~30s)
Run in terminal:
```powershell
docker compose run --rm runner python -m pytest -v
```
**What to point out to the professor:**
- **47 / 47 tests PASS** across 6 test modules (29 baseline + 18 added tests).
- Covers Silver validation rules, Spring/Fall DST boundaries, Great Expectations schema checks, deterministic MD5 `trip_id`, Bronze ingestion `.tmp` atomicity, Docker/SQL/dbt/Airflow contracts, and live HTTP RBAC/session cookies.

### Step 2 — Independent 3-Layer Reconciliation & Zero Data Loss (~45s)
Run in terminal:
```powershell
docker compose run --rm runner python -m src.verify --month 2025-01
```
**What to point out:**
- **Exact Zero Data Loss:** `3,475,226` Bronze = `3,251,618` Gold (`93.57%`) + `223,608` Quarantine (`6.43%`).
- **Transient Silver verified:** `persisted_silver_tables=0` (no staging or physical silver tables in Postgres).
- **Financial Reconciliation:** `fact_trip` = `agg_hourly_zone` = `agg_daily_trips` = `agg_zone_revenue` = **`$88,071,527.78`** and **`3,251,618`** trips.

### Step 3 — `dbt build` Warehouse Data Tests (~30s)
Run in terminal:
```powershell
docker compose run --rm runner dbt build --project-dir dbt --profiles-dir dbt
```
**What to point out:**
- **10 / 10 PASS** in ~4 seconds (`7` warehouse tests: `not_null`, 4 Star-Schema FK `relationships` tests including role-playing `dim_zone` pickup & drop-off, `unique_trip`, and `reconcile_marts` + `3` views).

### Step 4 — Crash Safety / Atomic Rollback Proof (~45s)
Run in terminal:
```powershell
# 1. Deliberately inject a crash mid-load after the first 50,000-row COPY
docker compose run --rm runner python -m src.pipeline --month 2025-01 --skip-download --fail-after-batch

# 2. Show audit.pipeline_runs recording the failed run + error message
docker compose exec -T postgres psql -U taxi_admin -d nyc_taxi -c "SELECT run_id, data_month, status, rows_loaded, error_message FROM audit.pipeline_runs ORDER BY run_id;"

# 3. Prove committed Gold data is 100% untouched
docker compose run --rm runner python -m src.verify --month 2025-01
```
**What to point out (line by line in terminal):**
1. **Command 1 output:** Point to the last line of the traceback: `RuntimeError: Injected failure after COPY` (the crash happened *after* deleting `2025-01` and copying 50k rows).
2. **Command 2 output:** Point to the `audit.pipeline_runs` table — `run_id = 1` is `success` (`3,251,618`), while the newly injected run is logged as `status = failed` with `error_message = Injected failure after COPY`.
3. **Command 3 output:** Point to `[PASS] 2025-01 · run 1 · 3,251,618 trips · $88,071,527.78 · all three layers reconciled` — proving PostgreSQL rolled back the half-written transaction completely so serving Gold data was never corrupted.

### Step 5 — Query Performance Benchmark (`EXPLAIN ANALYZE`) (~30s)
Run in terminal:
```powershell
docker compose run --rm runner python -m scripts.benchmark --month 2025-01
```
**What to point out:**
- Raw `gold.fact_trip` scans **only `fact_trip_2025_01`** (proving range-partition pruning): **301.31 ms**, **69,192** shared buffers (~540 MB).
- Pre-aggregated `gold.agg_daily_trips` uses primary-key index scan: **0.042 ms**, **2** buffers (16 KB) -> **7,174× speedup**!

### Step 6 — Database Least Privilege & Live 3-Role RBAC Web Demo (~1 min 30s)
1. **Prove DB read-only isolation in terminal:**
   ```powershell
   docker compose exec -T -e PGPASSWORD=taxi_reader_demo_2026 postgres psql -U taxi_web_reader -d nyc_taxi -c "DELETE FROM gold.fact_trip WHERE data_month = DATE '2025-01-01';"
   ```
   -> Immediately rejected: `ERROR: cannot execute DELETE in a read-only transaction`.
2. **Show Dashboard UI at `http://localhost:8501/login`:**
   - Log in as **Data Engineer** (`de` / `de123`):
     - `/de/pipeline`:
       - Show Run History (`run_id=1 success` vs `run_id=2 failed` from the rollback test).
       - Click **`2. Silver (in RAM)`** in the Medallion Funnel to show the 5 Bronze→Silver before/after transformation previews.
       - Click **`3. Gold Warehouse`** in the Medallion Funnel to open **"Gold Load & Mart Reconciliation"** → **"Fact vs Mart Trip Reconciliation"** chart showing all 4 tables (`fact_trip`, `agg_hourly_zone`, `agg_daily_trips`, `agg_zone_revenue`) reconciled at `3,251,618` trips and `$88,071,527.78` revenue.
     - `/de/quality`: show Quarantine rejection breakdown chart (`invalid_fare_amount`, `invalid_trip_distance`, etc.) and paginated raw JSON payloads (`223,608` rows).
     - `/de/warehouse`: show the **Interactive Gold Star Schema** (click `fact_trip` or `dim_zone` to highlight role-playing pickup/drop-off FKs), **Gold Table Row Volumes**, and live paginated PostgreSQL table preview.
   - Click **`Sign out / Switch role`** (bottom-left sidebar) and log in as **Transportation Analyst** (`transport` / `transport123`):
     - `/transport/overview`: show `3,251,618` trips, `3.17 mi` avg distance, `15.13 min` avg duration matching SQL.
     - `/transport/spatial`: in the top filter bar, switch **`Location role`** dropdown from **`Pickup`** to **`Drop-off`** — watch **"Top pickup zones by trips"** (`#161 Midtown Center: 161,299`) switch to **"Top drop-off zones by trips"** (`#236 Upper East Side North: 155,642`), proving role-playing `dim_zone`.
     - Open DevTools Console (F12) and run `await fetch('/api/pipeline?month=2025-01').then(r => r.status)` while logged in as `transport` → returns **`403`** (RBAC enforced).
   - *(Optional, 20s)* Click **`Sign out / Switch role`** and log in as **Business Analyst** (`business` / `business123`):
     - `/business/overview`: show **`$88,071,527.78`** (`$88.07M`) Total Revenue and **`$18.22`** Avg Base Fare matching SQL (`src.verify`).
     - `/business/zones`: show **"Pickup vs Drop-off Borough Revenue"** side-by-side comparison.

---

## 3. Slide-by-Slide Content Outline (5 Slides)

### Slide 1 — Testing Strategy & Coverage Architecture
- **6-Layer Verification Pyramid:**
  1. Unit & Contract (`pytest`: **47 / 47 PASS**)
  2. Real-Data Medallion & Data Quality (`2025-01`: **3,475,226 rows**)
  3. Independent Verification (`src.verify`) & `dbt build` (**10 / 10 PASS**)
  4. Fault Tolerance, Idempotency, Benchmark & Backup/Restore (**PASS**)
  5. Orchestration Contracts (Airflow Compose, DAG AST, `airflow_meta` DB)
  6. DB Least Privilege (**8 / 8 PASS**), Live 3×8 RBAC API (**24 / 24 PASS**) & SQL KPI Match (**100%**)

### Slide 2 — Data Quality & Zero-Loss Reconciliation (`2025-01`)
- **Accounting Invariant:** `Bronze (3,475,226) = Gold Fact (3,251,618 · 93.57%) + Quarantine (223,608 · 6.43%)`
- **Persisted Silver / Staging Tables:** `0` (verified via `information_schema`)
- **Top Quarantine Reasons:**
  - `invalid_fare_amount`: `130,458` (58.34%)
  - `invalid_trip_distance`: `90,196` (40.34%)
  - `invalid_duration`: `2,071` (0.93%)
  - `speed_over_100_mph`: `741` (0.33%)
  - `distance_over_300_miles` (97), `invalid_total_amount` (23), `out_of_month` (22)
- **All 3 Gold Marts Reconciled:** `agg_hourly_zone` (92,015 rows), `agg_daily_trips` (31 rows), `agg_zone_revenue` (259 rows) -> exact `3,251,618` trips and `$88,071,527.78`.

### Slide 3 — Reliability, Fault Injection & Performance Benchmark
- **Atomic Rollback (`--fail-after-batch`):** Mid-load crash rolls back cleanly; `audit.pipeline_runs` logs `failed`; Gold stays 100% intact.
- **Synthetic Edge-Case Suite (`nyc_taxi_test_synth`):**
  - Cross-batch deduplication & batch-size invariance (`500` vs `50,000`) -> identical `1,200` facts / `$37,209.60` / `duplicate_trip_id=1`.
  - 100%-invalid input (`1,203/1,203`) -> all quarantined, run `failed`, prior Gold untouched.
  - Real-vs-synthetic DB isolation guard -> blocks mixing datasets.
- **Disaster Recovery:** 156 MB `pg_dump -Fc` -> `pg_restore` -> `src.verify` PASS.
- **Query Benchmark (`EXPLAIN ANALYZE`):**
  - `gold.fact_trip` (partition-pruned `fact_trip_2025_01`): `301.31 ms` | `69,192` buffers
  - `gold.agg_daily_trips` (Gold Mart PK scan): **`0.042 ms`** | **`2` buffers** (**7,174× faster**, **34,596× fewer page reads**)

### Slide 4 — Security, DB Least Privilege & 3×8 RBAC Matrix
- **PostgreSQL ACLs (`taxi_web_reader`):**
  - Allowed: `SELECT` on `gold.*`, `quarantine.*`, approved columns of `audit.pipeline_runs`.
  - Denied: `DELETE`/`INSERT` (`read-only transaction`), `SELECT error_message` (column ACL), `CONNECT airflow_meta`.
- **Web RBAC & Session Security:**
  - HMAC-SHA256 signed `HttpOnly; SameSite=Lax` cookies; CSP `frame-ancestors 'none'`; `X-Content-Type-Options: nosniff`.
  - 24/24 live endpoint tests verified (`transport`, `business`, `de` strictly isolated with `200`/`403`; unauth/tampered -> `401`; bad filters -> `400`).

### Slide 5 — Expected vs. Actual KPI Reconciliation & Summary
- **Overall:** **32 / 32** Test Cases verified (31 live runtime PASS + 1 Airflow static/DB contract PASS).
- **Dashboard API = Direct SQL (100% Exact):**
  - Trips: `3,251,618` | Revenue: `$88,071,527.78` | Avg Fare: `$18.22` | Avg Dist: `3.17 mi` | Avg Dur: `15.13 min`
  - Top Pickup Zone: `#161 Midtown Center` (`161,299` trips) | Top Revenue Zone: `#132 JFK Airport` (`$10.91M`)
  - Role-playing Drop-off Zone (`dim_zone`): `#236 Upper East Side North` (`155,642` trips), totals exact.

---

## 4. Anticipated Professor Q&A (Defense Cheat Sheet)

1. **Q: Why are there no Silver tables in PostgreSQL? How do you know Silver actually ran?**  
   **A:** Silver is intentionally transient in RAM (50,000-row streaming batches) to avoid duplicating multi-GB intermediate storage. We prove Silver ran via: (i) Great Expectations schema validation, (ii) 5 Bronze→Silver before/after transformation samples stored in `audit.pipeline_runs.preview` (visible in `/de/pipeline`), (iii) 223,608 rejected rows captured in `quarantine.rejected_trip`, and (iv) `src.verify` asserting `persisted_silver_tables=0`.

2. **Q: How do you guarantee zero data loss when 6.43% of records are rejected?**  
   **A:** Every Bronze row is strictly partitioned into either `gold.fact_trip` or `quarantine.rejected_trip` (with its exact `source_row`, rejection `reason`, and full original JSONB payload). Both `src/pipeline.py` (pre-commit) and `src/verify.py` (post-commit) enforce `rows_read == rows_loaded + rows_rejected` (`3,475,226 = 3,251,618 + 223,608`), backed by a PostgreSQL `CHECK` constraint on `audit.pipeline_runs`.

3. **Q: What happens if the pipeline crashes halfway through loading 3.47M rows?**  
   **A:** The entire monthly load (`DELETE` active month, `COPY` into `fact_trip` & `quarantine`, rebuild 3 marts, reconcile totals) runs inside a single PostgreSQL ACID transaction (`with conn.transaction():`). We proved this live with `--fail-after-batch`: PostgreSQL rolled back everything, recorded `status='failed'` in `audit.pipeline_runs`, and kept the previously serving Gold data 100% intact.

4. **Q: Since Silver processes 50,000 rows per batch, can duplicate trips slip through across different batches?**  
   **A:** No. Each trip gets a deterministic MD5 `trip_id` computed from normalized attributes, tracked across the entire monthly file in `seen` (and enforced by `PRIMARY KEY (data_month, trip_id)` in Postgres). We explicitly tested this with `batch_size=500` vs `50,000` where row 1,201 duplicated row 1 (batch 3 vs batch 1) — it caught `duplicate_trip_id=1` identically in both runs.

5. **Q: How do you handle Daylight Saving Time (DST) transitions in NYC?**  
   **A:** Open-Meteo is fetched in UTC extending $+1$ day past month end so the final NY local hours (`Feb 1 00:00–04:00 UTC`) are never missing. In Spring (`test_spring_dst`), March has 743 local hours and nonexistent `02:xx` trips are quarantined as `nonexistent_dst_hour`. In Fall (`test_fall_dst`), November's repeated `01:xx` hour is aggregated into 1 `dim_weather` row (`observations=2`) so joins never fan out trips, while `fact_trip.dst_ambiguous` flags those trips.

6. **Q: Why did `invalid_fare_amount` reject 130,458 rows in Jan 2025?**  
   **A:** Real NYC TLC datasets contain negative/zero fares from credit-card disputes, voided trips, and refund adjustments. Because our analytics measure valid revenue-generating rides (`fare_amount >= $0.005` and `total_amount >= $0.005`), those records are cleanly isolated in Quarantine rather than distorting average fares or revenue KPIs.

7. **Q: How do you prove the dashboard cannot modify or leak sensitive warehouse data?**  
   **A:** Defense-in-depth at two layers: (i) at the application layer, HMAC-SHA256 signed `HttpOnly` cookies enforce a strict 3-role RBAC matrix (24/24 endpoints tested live); (ii) at the database layer, the dashboard connects as `taxi_web_reader` with `default_transaction_read_only = on`, column-level grants excluding `audit.pipeline_runs.error_message`, and zero connect access to `airflow_meta` (8/8 ACL tests verified).

8. **Q: Why wasn't the live Airflow container executed in this test cycle?**  
   **A:** We validated `compose.airflow.yaml` (`docker compose config --quiet`), verified the dedicated `airflow_meta` DB and `taxi_airflow` role in PostgreSQL, and AST/contract-tested `nyc_taxi_monthly_pipeline` (`TC-24`, `TC-25`). The 1.5 GB Airflow runtime image was omitted to conserve local disk/time during this test run, and prior team validation (`docs/VALIDATION.md`) verified `dag.test()`.

---

## 5. How to Publish the Report on Overleaf (30 Seconds)

1. Go to [https://www.overleaf.com](https://www.overleaf.com) and click **New Project -> Blank Project** (name it e.g. `NYC Taxi Platform - Testing Report`).
2. Open [`report/testing_report.tex`](../report/testing_report.tex), select all, and paste it into Overleaf's `main.tex` (replacing the default template).
3. Ensure Compiler is set to **`pdfLaTeX`** (Overleaf default) and click **Recompile** — all tables, TikZ architecture diagram, and pgfplots Quarantine chart compile natively with zero external image uploads needed.
4. Click **Share -> Turn on link sharing** (View or Edit link) and send the Overleaf link to your teammate!
