"""Targeted unit and contract tests for ingestion, Silver rules, dimensions, and infra/DAG contracts."""
import ast
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

import numpy as np
import pandas as pd
import pyarrow as pa
import pyarrow.parquet as pq
import yaml

from src.ingestion.taxi import (
    ingest_taxi_month,
    stream_download_atomic,
    validate_month_arg,
)
from src.ingestion.weather import get_month_date_range, ingest_weather_month
from src.pipeline import prepare_dimensions
from src.processing.silver import clean_batch

ROOT = Path(__file__).resolve().parent.parent


class IngestionTests(unittest.TestCase):
    def test_validate_month_arg_valid_and_invalid(self):
        for valid in ('2025-01', '2024-02', '2025-12', '2026-06'):
            self.assertEqual(validate_month_arg(valid), valid)
        for bad in ('2025-00', '2025-13', '2025-1', '25-01', '', '2025-01-01', '2025-01;DROP'):
            with self.assertRaises(ValueError, msg=f'Expected rejection for {bad!r}'):
                validate_month_arg(bad)

    def test_weather_date_range_extends_one_day_utc(self):
        self.assertEqual(get_month_date_range('2025-01'), ('2025-01-01', '2025-02-01', 768))
        self.assertEqual(get_month_date_range('2025-02'), ('2025-02-01', '2025-03-01', 696))
        self.assertEqual(get_month_date_range('2024-02'), ('2024-02-01', '2024-03-01', 720))
        self.assertEqual(get_month_date_range('2025-12'), ('2025-12-01', '2026-01-01', 768))

    def test_stream_download_atomic_cleans_tmp_on_empty_or_failed_validation(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            dest = Path(tmpdir) / 'sample.parquet'
            tmp_file = dest.with_suffix('.parquet.tmp')

            # Case 1: Empty payload raises IOError and leaves no partial file
            empty_resp = MagicMock()
            empty_resp.iter_bytes.return_value = [b'']
            empty_resp.__enter__.return_value = empty_resp
            client_mock = MagicMock()
            client_mock.__enter__.return_value = client_mock
            client_mock.stream.return_value = empty_resp

            with patch('src.ingestion.taxi.httpx.Client', return_value=client_mock):
                with self.assertRaises(IOError):
                    stream_download_atomic.__wrapped__('https://example.invalid/empty.parquet', dest)
            self.assertFalse(dest.exists())
            self.assertFalse(tmp_file.exists())

            # Case 2: Validator rejects payload -> tmp cleaned up, dest not created
            bad_resp = MagicMock()
            bad_resp.iter_bytes.return_value = [b'not-a-valid-parquet']
            bad_resp.__enter__.return_value = bad_resp
            client_mock.stream.return_value = bad_resp

            def fail_validator(_path):
                raise ValueError('corrupted payload')

            with patch('src.ingestion.taxi.httpx.Client', return_value=client_mock):
                with self.assertRaises(ValueError):
                    stream_download_atomic.__wrapped__(
                        'https://example.invalid/corrupt.parquet', dest, validate=fail_validator
                    )
            self.assertFalse(dest.exists())
            self.assertFalse(tmp_file.exists())

    def test_ingest_taxi_month_skips_cached_file_without_force(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            bronze_taxi = Path(tmpdir)
            cached = bronze_taxi / 'yellow_tripdata_2025-01.parquet'
            pq.write_table(pa.table({'a': [1, 2, 3]}), cached)

            with patch('src.ingestion.taxi.BRONZE_TAXI_DIR', bronze_taxi), \
                    patch('src.ingestion.taxi.stream_download_atomic') as mock_dl:
                out = ingest_taxi_month('2025-01', force=False)
                self.assertEqual(out, cached)
                mock_dl.assert_not_called()

    def test_ingest_weather_month_rejects_incomplete_and_writes_atomically(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            root = Path(tmpdir)
            audit_file = root / 'ingestion_audit.jsonl'

            # Incomplete weather response (< 768 hours for Jan)
            short_payload = {
                'latitude': 40.78,
                'longitude': -73.97,
                'hourly': {
                    'time': ['2025-01-01T00:00', '2025-01-01T01:00'],
                    'temperature_2m': [5.0, 4.5],
                    'precipitation': [0.0, 0.0],
                    'rain': [0.0, 0.0],
                    'snowfall': [0.0, 0.0],
                    'wind_speed_10m': [10.0, 11.0],
                    'weather_code': [0, 1],
                },
            }
            with patch('src.ingestion.weather.BRONZE_WEATHER_DIR', root), \
                    patch('src.ingestion.taxi.AUDIT_LOG_PATH', audit_file), \
                    patch('src.ingestion.weather.fetch_open_meteo_month', return_value=(short_payload, b'{}')):
                with self.assertRaisesRegex(RuntimeError, 'Incomplete weather response'):
                    ingest_weather_month('2025-01', force=True)
            self.assertFalse((root / 'weather_2025-01.parquet').exists())

            # Complete 768-hour response writes Parquet + JSON + audit entry (no sha256)
            times = pd.date_range('2025-01-01', periods=768, freq='h').strftime('%Y-%m-%dT%H:%M').tolist()
            full_payload = {
                'latitude': 40.78,
                'longitude': -73.97,
                'hourly': {
                    'time': times,
                    'temperature_2m': [5.0] * 768,
                    'precipitation': [0.0] * 768,
                    'rain': [0.0] * 768,
                    'snowfall': [0.0] * 768,
                    'wind_speed_10m': [10.0] * 768,
                    'weather_code': [0] * 768,
                },
            }
            raw_bytes = json.dumps(full_payload).encode('utf-8')
            with patch('src.ingestion.weather.BRONZE_WEATHER_DIR', root), \
                    patch('src.ingestion.taxi.AUDIT_LOG_PATH', audit_file), \
                    patch('src.ingestion.weather.fetch_open_meteo_month', return_value=(full_payload, raw_bytes)):
                out = ingest_weather_month('2025-01', force=True)
            self.assertTrue(out.is_file())
            self.assertTrue((root / 'weather_2025-01.json').is_file())
            self.assertEqual(pq.read_metadata(out).num_rows, 768)
            audit_entry = json.loads(audit_file.read_text(encoding='utf-8').strip())
            self.assertEqual(audit_entry['dataset'], 'bronze_weather')
            self.assertEqual(audit_entry['row_count'], 768)
            self.assertNotIn('sha256', audit_entry)


class ExtendedSilverAndDimensionTests(unittest.TestCase):
    def _base_row(self, **overrides):
        row = dict(
            tpep_pickup_datetime='2025-01-10 10:00:00',
            tpep_dropoff_datetime='2025-01-10 10:15:00',
            PULocationID=132,
            DOLocationID=161,
            trip_distance=5.0,
            fare_amount=20.0,
            total_amount=25.0,
            passenger_count=2,
            payment_type=1,
            tip_amount=3.5,
        )
        row.update(overrides)
        return pd.DataFrame([row])

    def test_all_silver_rejection_rules(self):
        zones = {132, 161}
        cases = [
            ('invalid_timestamp', dict(tpep_pickup_datetime='not-a-timestamp')),
            ('invalid_duration', dict(tpep_dropoff_datetime='2025-01-10 09:55:00')),
            ('invalid_duration', dict(tpep_dropoff_datetime='2025-01-11 10:01:00')),  # > 1440 min
            ('invalid_fare_amount', dict(fare_amount=0.0)),
            ('invalid_fare_amount', dict(fare_amount=-5.0)),
            ('invalid_total_amount', dict(total_amount=0.0)),
            ('distance_over_300_miles', dict(trip_distance=300.5, tpep_dropoff_datetime='2025-01-10 16:00:00')),
            ('speed_over_100_mph', dict(trip_distance=30.0, tpep_dropoff_datetime='2025-01-10 10:10:00')),  # 180 mph
        ]
        for expected_reason, overrides in cases:
            with self.subTest(reason=expected_reason, overrides=overrides):
                good, bad = clean_batch(self._base_row(**overrides), '2025-01', 0, zones)
                self.assertEqual(len(good), 0)
                self.assertEqual(len(bad), 1)
                self.assertEqual(bad.reason.iloc[0], expected_reason)

    def test_optional_field_clamping_to_null(self):
        raw = self._base_row(passenger_count=12, payment_type=9, tip_amount=-4.0)
        good, bad = clean_batch(raw, '2025-01', 0, {132, 161})
        self.assertEqual((len(good), len(bad)), (1, 0))
        self.assertTrue(pd.isna(good.passenger_count.iloc[0]))
        self.assertTrue(pd.isna(good.payment_type.iloc[0]))
        self.assertTrue(pd.isna(good.tip_amount.iloc[0]))

    def test_dimension_validation_rejects_bad_zones_and_weather(self):
        utc = pd.date_range('2025-01-01', '2025-02-02', tz='UTC', freq='h', inclusive='left')
        valid_weather = pd.DataFrame({
            'observation_time_utc': utc.strftime('%Y-%m-%dT%H:%M'),
            'temperature_2m': 4.0,
            'precipitation': 0.0,
        })

        # Duplicate LocationID rejected
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            (root / 'taxi_zone_lookup.csv').write_text(
                'LocationID,Borough,Zone,service_zone\n1,Manhattan,ZoneA,Yellow\n1,Queens,ZoneB,Yellow\n',
                encoding='utf-8',
            )
            valid_weather.to_parquet(root / 'weather_2025-01.parquet')
            with patch('src.pipeline.BRONZE_ZONES_DIR', root), patch('src.pipeline.BRONZE_WEATHER_DIR', root):
                with self.assertRaisesRegex(ValueError, 'Invalid or duplicate zone dimension'):
                    prepare_dimensions('2025-01')

        # Extreme out-of-range temperature (> 60 C) rejected
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            (root / 'taxi_zone_lookup.csv').write_text(
                'LocationID,Borough,Zone,service_zone\n1,Manhattan,ZoneA,Yellow\n',
                encoding='utf-8',
            )
            bad_weather = valid_weather.copy()
            bad_weather.loc[10, 'temperature_2m'] = 75.0
            bad_weather.to_parquet(root / 'weather_2025-01.parquet')
            with patch('src.pipeline.BRONZE_ZONES_DIR', root), patch('src.pipeline.BRONZE_WEATHER_DIR', root):
                with self.assertRaisesRegex(ValueError, 'Invalid weather values'):
                    prepare_dimensions('2025-01')

        # Negative precipitation rejected
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            (root / 'taxi_zone_lookup.csv').write_text(
                'LocationID,Borough,Zone,service_zone\n1,Manhattan,ZoneA,Yellow\n',
                encoding='utf-8',
            )
            bad_precip = valid_weather.copy()
            bad_precip.loc[15, 'precipitation'] = -1.2
            bad_precip.to_parquet(root / 'weather_2025-01.parquet')
            with patch('src.pipeline.BRONZE_ZONES_DIR', root), patch('src.pipeline.BRONZE_WEATHER_DIR', root):
                with self.assertRaisesRegex(ValueError, 'Invalid weather values'):
                    prepare_dimensions('2025-01')


class InfrastructureAndOrchestrationContractTests(unittest.TestCase):
    def test_compose_security_and_service_contracts(self):
        compose = yaml.safe_load((ROOT / 'compose.yaml').read_text(encoding='utf-8'))
        services = compose['services']
        self.assertTrue({'postgres', 'setup', 'runner', 'dashboard'}.issubset(services))
        # Postgres must not publish ports to host
        self.assertNotIn('ports', services['postgres'])
        # Dashboard must bind to localhost only and use read-only DB role
        self.assertTrue(services['dashboard']['ports'][0].startswith('127.0.0.1:'))
        self.assertEqual(services['dashboard']['environment']['POSTGRES_USER'], 'taxi_web_reader')

        af = yaml.safe_load((ROOT / 'compose.airflow.yaml').read_text(encoding='utf-8'))
        self.assertEqual(set(af['services']), {'airflow-init', 'airflow-webserver', 'airflow-scheduler'})
        self.assertTrue(af['services']['airflow-webserver']['ports'][0].startswith('127.0.0.1:'))

    def test_gold_sql_star_schema_and_constraints(self):
        ddl = (ROOT / 'docker' / 'postgres' / 'init' / '01_gold.sql').read_text(encoding='utf-8')
        for fragment in (
            'CREATE SCHEMA IF NOT EXISTS gold',
            'CREATE SCHEMA IF NOT EXISTS audit',
            'CREATE SCHEMA IF NOT EXISTS quarantine',
            'CREATE TABLE IF NOT EXISTS gold.dim_date',
            'CREATE TABLE IF NOT EXISTS gold.dim_zone',
            'CREATE TABLE IF NOT EXISTS gold.dim_weather',
            'CREATE TABLE IF NOT EXISTS gold.fact_trip',
            'PARTITION BY RANGE (data_month)',
            'REFERENCES gold.dim_date',
            'REFERENCES gold.dim_weather',
            'REFERENCES gold.dim_zone',
            'CREATE TABLE IF NOT EXISTS gold.agg_hourly_zone',
            'CREATE TABLE IF NOT EXISTS gold.agg_daily_trips',
            'CREATE TABLE IF NOT EXISTS gold.agg_zone_revenue',
            'CREATE TABLE IF NOT EXISTS audit.pipeline_runs',
            'CREATE TABLE IF NOT EXISTS quarantine.rejected_trip',
            'CREATE OR REPLACE VIEW quarantine.rejection_summary',
        ):
            self.assertIn(fragment, ddl)

    def test_dbt_models_and_tests_contract(self):
        sources = yaml.safe_load((ROOT / 'dbt' / 'models' / 'sources.yml').read_text(encoding='utf-8'))
        tables = {t['name'] for t in sources['sources'][0]['tables']}
        self.assertEqual(
            tables,
            {'fact_trip', 'dim_zone', 'dim_date', 'dim_weather', 'agg_hourly_zone', 'agg_daily_trips', 'agg_zone_revenue'},
        )
        for model in ('agg_daily_trips.sql', 'agg_hourly_zone.sql', 'agg_zone_revenue.sql'):
            self.assertTrue((ROOT / 'dbt' / 'models' / model).is_file())
        for test_sql in ('reconcile_marts.sql', 'unique_trip.sql'):
            self.assertTrue((ROOT / 'dbt' / 'tests' / test_sql).is_file())

    def test_airflow_dag_syntax_and_contract(self):
        dag_src = (ROOT / 'airflow' / 'dags' / 'nyc_taxi_monthly.py').read_text(encoding='utf-8')
        ast.parse(dag_src)
        for fragment in (
            "'nyc_taxi_monthly_pipeline'",
            "'0 6 15 * *'",
            'max_active_runs=1',
            'catchup=False',
            "'retries': 2",
            "task_id='ingest_bronze'",
            "task_id='silver_transform_and_load_gold'",
            "task_id='verify_gold'",
            'bronze >> silver_gold >> checked',
            'replay_bronze',
        ):
            self.assertIn(fragment, dag_src)


if __name__ == '__main__':
    unittest.main()
