import unittest
from types import SimpleNamespace
from unittest.mock import MagicMock

from src.dashboard import (
    STATIC_ASSETS,
    _parse_filters,
    _strip_bronze_sha,
    analytics,
    business_economics,
    catalog,
    pipeline,
    summarize_weather_conditions,
    summarize_weather_groups,
    transport_corridors,
)
from src.pipeline import trip_digest
from src.processing.silver import REQUIRED
from src.quality import check_taxi_schema


class QualityAndDashboardTests(unittest.TestCase):
    def test_check_taxi_schema_valid_and_missing(self):
        check_taxi_schema(REQUIRED + ['extra'])
        with self.assertRaisesRegex(ValueError, 'missing columns'):
            check_taxi_schema([c for c in REQUIRED if c != 'fare_amount'])

    def test_trip_digest_deterministic(self):
        from datetime import datetime
        clean = SimpleNamespace(
            pickup_datetime=datetime(2025, 1, 2, 10, 0, 0),
            dropoff_datetime=datetime(2025, 1, 2, 10, 15, 0),
            pickup_location_id=1,
            dropoff_location_id=2,
            trip_distance=2.5,
            fare_amount=12.0,
            total_amount=15.5,
        )
        d1 = trip_digest(clean, (1, 1, 1, 1, 2.0, None, None, None, None, None, None, None))
        d2 = trip_digest(clean, (1, 1, 1, 1, 2.0, None, None, None, None, None, None, None))
        d3 = trip_digest(clean, (2, 1, 1, 1, 2.0, None, None, None, None, None, None, None))
        self.assertEqual(d1, d2)
        self.assertNotEqual(d1, d3)
        self.assertEqual(len(d1.hex()), 32)

    def test_weather_groups_sorted_numerically(self):
        hourly = [
            {'temperature_c': 12.0, 'trips': 10, 'precipitation_mm': 0.0},
            {'temperature_c': -3.0, 'trips': 4, 'precipitation_mm': 0.5},
            {'temperature_c': 6.0, 'trips': 8, 'precipitation_mm': 0.0},
            {'temperature_c': 14.0, 'trips': 20, 'precipitation_mm': 1.0},
        ]
        groups = summarize_weather_groups(hourly)
        self.assertEqual(
            [g['temperature_band'] for g in groups],
            ['-5 to under 0 °C', '5 to under 10 °C', '10 to under 15 °C'],
        )
        self.assertEqual(groups[2]['hours'], 2)
        self.assertEqual(groups[2]['trips'], 30)
        self.assertEqual(groups[2]['trips_per_hour'], 15.0)

    def test_analytics_rejects_invalid_filters(self):
        from datetime import date
        conn = MagicMock()
        start, end = date(2025, 1, 1), date(2025, 2, 1)

        with self.assertRaisesRegex(ValueError, 'location role'):
            analytics(conn, start, end, lambda k, d: 'invalid' if k == 'location_role' else d)
        with self.assertRaisesRegex(ValueError, 'outside the loaded data range'):
            analytics(conn, start, end, lambda k, d: '2025-02-01' if k == 'date_to' else d)
        with self.assertRaisesRegex(ValueError, 'weather filter'):
            analytics(conn, start, end, lambda k, d: 'storm' if k == 'weather' else d)
        with self.assertRaisesRegex(ValueError, 'hour filter'):
            analytics(conn, start, end, lambda k, d: '25' if k == 'hour' else d)

        with self.assertRaisesRegex(ValueError, 'location role'):
            transport_corridors(conn, start, end, lambda k, d: 'bad' if k == 'location_role' else d)
        with self.assertRaisesRegex(ValueError, 'weather filter'):
            business_economics(conn, start, end, lambda k, d: 'hail' if k == 'weather' else d)

    def test_pipeline_strips_legacy_bronze_sha(self):
        stripped = _strip_bronze_sha([
            {'file': 'yellow_tripdata_2025-01.parquet', 'rows': 100, 'bytes': 2048, 'sha256': 'abc123'},
        ])
        self.assertEqual(stripped, [{'file': 'yellow_tripdata_2025-01.parquet', 'rows': 100, 'bytes': 2048}])

        from datetime import date
        conn = MagicMock()
        runs = [{'run_id': 7, 'status': 'success', 'source_kind': 'synthetic', 'started_at': None,
                 'finished_at': None, 'rows_read': 10, 'rows_loaded': 10, 'rows_rejected': 0}]
        run_row = {
            'run_id': 7,
            'status': 'success',
            'source_kind': 'synthetic',
            'started_at': None,
            'finished_at': None,
            'rows_read': 10,
            'rows_loaded': 10,
            'rows_rejected': 0,
            'bronze_files': [{'file': 'a.parquet', 'rows': 10, 'bytes': 512, 'sha256': 'deadbeef'}],
            'preview': [],
        }
        conn.execute.return_value.fetchall.side_effect = [runs, [], []]
        conn.execute.return_value.fetchone.return_value = run_row
        res = pipeline(conn, date(2025, 1, 1), 0, None, 1)
        self.assertNotIn('sha256', res['run']['bronze_files'][0])

    def test_cross_month_and_cross_year_date_filters(self):
        from datetime import date
        start, end = date(2024, 11, 1), date(2026, 1, 1)
        role, col, args = _parse_filters(
            start,
            end,
            lambda k, d: {'date_from': '2024-11-15', 'date_to': '2025-12-31'}.get(k, d),
        )
        self.assertEqual(role, 'pickup')
        self.assertEqual(col, 'pickup_location_id')
        self.assertEqual(args['date_from'], date(2024, 11, 15))
        self.assertEqual(args['date_to'], date(2025, 12, 31))
        self.assertEqual(args['month_from'], date(2024, 11, 1))
        self.assertEqual(args['month_to'], date(2025, 12, 1))

        with self.assertRaisesRegex(ValueError, 'outside the loaded data range'):
            _parse_filters(start, end, lambda k, d: {'date_from': '2024-10-31', 'date_to': '2025-01-10'}.get(k, d))

    def test_weather_conditions_summary(self):
        hourly = [
            {'temperature_c': 14.0, 'precipitation_mm': 0.0, 'trips': 100, 'revenue': 2000.0, 'fares': 1500.0, 'distance': 300.0, 'duration': 900.0},
            {'temperature_c': 2.0, 'precipitation_mm': 0.0, 'trips': 80, 'revenue': 1600.0, 'fares': 1200.0, 'distance': 240.0, 'duration': 720.0},
            {'temperature_c': 8.0, 'precipitation_mm': 1.2, 'trips': 60, 'revenue': 1500.0, 'fares': 1100.0, 'distance': 180.0, 'duration': 600.0},
            {'temperature_c': 9.0, 'precipitation_mm': 3.5, 'trips': 40, 'revenue': 1100.0, 'fares': 800.0, 'distance': 120.0, 'duration': 480.0},
            {'temperature_c': -2.0, 'precipitation_mm': 0.8, 'trips': 50, 'revenue': 1250.0, 'fares': 900.0, 'distance': 150.0, 'duration': 600.0},
        ]
        summary = summarize_weather_conditions(hourly)
        self.assertEqual(
            [item['key'] for item in summary],
            ['clear_mild', 'cold_dry', 'light_rain', 'heavy_rain', 'snow_freezing'],
        )
        clear = summary[0]
        self.assertEqual(clear['hours'], 1)
        self.assertEqual(clear['revenue_per_hour'], 2000.0)
        self.assertEqual(clear['avg_revenue_per_trip'], 20.0)
        self.assertEqual(clear['avg_speed_mph'], 20.0)
        heavy = summary[3]
        self.assertAlmostEqual(heavy['extras_share_pct'], (300.0 / 1100.0) * 100.0)

    def test_catalog_date_bounds_defaults_to_latest_month(self):
        from datetime import date
        conn = MagicMock()
        months = [
            {'data_month': date(2025, 3, 1), 'has_gold': True, 'source_kind': 'tlc', 'month': '2025-03'},
            {'data_month': date(2025, 2, 1), 'has_gold': True, 'source_kind': 'tlc', 'month': '2025-02'},
            {'data_month': date(2025, 1, 1), 'has_gold': True, 'source_kind': 'tlc', 'month': '2025-01'},
        ]
        conn.execute.return_value.fetchall.side_effect = [months, []]
        res = catalog(conn)
        self.assertEqual(res['date_bounds'], {
            'min_date': '2025-01-01',
            'max_date': '2025-03-31',
            'default_from': '2025-03-01',
            'default_to': '2025-03-31',
            'loaded_months': ['2025-01', '2025-02', '2025-03'],
        })

    def test_map_assets_and_geojson_valid(self):
        import json
        from pathlib import Path

        root = Path(__file__).resolve().parent.parent
        for route in (
            '/assets/leaflet.css',
            '/assets/leaflet.js',
            '/assets/nyc_boroughs.geojson',
            '/assets/nyc_taxi_zones.geojson',
        ):
            self.assertIn(route, STATIC_ASSETS)
            rel_path, _ = STATIC_ASSETS[route]
            self.assertTrue((root / 'dashboard' / rel_path).is_file(), f'Missing {rel_path}')

        boroughs = json.loads((root / 'dashboard' / 'assets' / 'nyc_boroughs.geojson').read_text(encoding='utf-8'))
        self.assertEqual(boroughs['type'], 'FeatureCollection')
        self.assertEqual(
            {f['properties']['borough'] for f in boroughs['features']},
            {'Bronx', 'Brooklyn', 'Manhattan', 'Queens', 'Staten Island'},
        )

        zones = json.loads((root / 'dashboard' / 'assets' / 'nyc_taxi_zones.geojson').read_text(encoding='utf-8'))
        self.assertEqual(zones['type'], 'FeatureCollection')
        self.assertGreaterEqual(len(zones['features']), 260)
        zone_ids = {int(f['properties']['location_id']) for f in zones['features']}
        self.assertTrue({1, 132, 161}.issubset(zone_ids))


if __name__ == '__main__':
    unittest.main()
