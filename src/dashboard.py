"""Local read-only dashboard and JSON API with RBAC for the NYC Taxi warehouse."""
import json
import logging
from datetime import date, timedelta
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlsplit

import psycopg
from psycopg import sql
from psycopg.rows import dict_row

from src.auth import (
    DEFAULT_SESSION_TTL,
    SESSION_COOKIE_NAME,
    SPA_ROUTES,
    create_session_token,
    get_session_user,
    is_api_authorized,
    public_demo_accounts,
    verify_credentials,
)
from src.config import BASE_DIR, connection_kwargs
from src.ingestion.taxi import validate_month_arg

STATIC_ASSETS = {
    '/styles.css': ('styles.css', 'text/css'),
    '/charts.js': ('charts.js', 'text/javascript'),
    '/app.js': ('app.js', 'text/javascript'),
    '/assets/leaflet.css': ('assets/leaflet.css', 'text/css'),
    '/assets/leaflet.js': ('assets/leaflet.js', 'text/javascript'),
    '/assets/nyc_boroughs.geojson': ('assets/nyc_boroughs.geojson', 'application/json'),
    '/assets/nyc_taxi_zones.geojson': ('assets/nyc_taxi_zones.geojson', 'application/json'),
}
SPA_ENTRY_PATHS = frozenset({'/', '/login'}) | SPA_ROUTES

API_ROUTES = frozenset({
    '/api/catalog',
    '/api/analytics',
    '/api/distance',
    '/api/pipeline',
    '/api/gold',
    '/api/transport/corridors',
    '/api/business/economics',
    '/api/de/warehouse-summary',
})

DATASETS = {
    'fact_trip': """
        SELECT t.trip_id, t.source_row, t.pickup_datetime, t.dropoff_datetime,
               t.pickup_date, t.pickup_hour, t.pickup_location_id, t.dropoff_location_id,
               pu.zone_name AS pickup_zone, dof.zone_name AS dropoff_zone,
               d.iso_weekday, w.temperature_c, w.precipitation_mm, t.trip_distance,
               t.fare_amount, t.tip_amount, t.total_amount, t.duration_minutes, t.payment_type
        FROM (SELECT * FROM gold.fact_trip WHERE data_month=%s
              ORDER BY source_row LIMIT 25 OFFSET %s) t
        JOIN gold.dim_zone pu ON pu.location_id=t.pickup_location_id
        JOIN gold.dim_zone dof ON dof.location_id=t.dropoff_location_id
        JOIN gold.dim_date d ON d.date_key=t.pickup_date
        JOIN gold.dim_weather w ON w.hour_local=t.pickup_hour
        ORDER BY t.source_row
    """,
    'dim_date': 'SELECT * FROM gold.dim_date WHERE date_key >= %s AND date_key < %s ORDER BY date_key LIMIT 25 OFFSET %s',
    'dim_zone': 'SELECT * FROM gold.dim_zone ORDER BY location_id LIMIT 25 OFFSET %s',
    'dim_weather': 'SELECT * FROM gold.dim_weather WHERE hour_local >= %s AND hour_local < %s ORDER BY hour_local LIMIT 25 OFFSET %s',
    'agg_hourly_zone': 'SELECT * FROM gold.agg_hourly_zone WHERE data_month=%s ORDER BY pickup_hour, location_id LIMIT 25 OFFSET %s',
    'agg_daily_trips': 'SELECT * FROM gold.agg_daily_trips WHERE data_month=%s ORDER BY pickup_date LIMIT 25 OFFSET %s',
    'agg_zone_revenue': 'SELECT * FROM gold.agg_zone_revenue WHERE data_month=%s ORDER BY total_revenue DESC, location_id LIMIT 25 OFFSET %s',
}

DATASET_COUNTS = {
    'fact_trip': 'SELECT count(*) AS total FROM gold.fact_trip WHERE data_month=%s',
    'dim_date': 'SELECT count(*) AS total FROM gold.dim_date WHERE date_key >= %s AND date_key < %s',
    'dim_zone': 'SELECT count(*) AS total FROM gold.dim_zone',
    'dim_weather': 'SELECT count(*) AS total FROM gold.dim_weather WHERE hour_local >= %s AND hour_local < %s',
    'agg_hourly_zone': 'SELECT count(*) AS total FROM gold.agg_hourly_zone WHERE data_month=%s',
    'agg_daily_trips': 'SELECT count(*) AS total FROM gold.agg_daily_trips WHERE data_month=%s',
    'agg_zone_revenue': 'SELECT count(*) AS total FROM gold.agg_zone_revenue WHERE data_month=%s',
}

PAYMENT_LABELS = {
    1: 'Credit card',
    2: 'Cash',
    3: 'No charge',
    4: 'Dispute',
    5: 'Unknown',
    6: 'Voided',
    0: 'Unrecorded',
}

TIP_BRACKET_LABELS = {
    1: 'No tip (0%)',
    2: 'Low (<10%)',
    3: 'Standard (10–20%)',
    4: 'Generous (20–30%)',
    5: 'High (30%+)',
}

STAR_SCHEMA_TABLES = {
    'fact_trip': {
        'title': 'gold.fact_trip',
        'kind': 'fact',
        'badge': 'FACT TABLE',
        'grain': 'One validated Yellow Taxi trip per row (monthly partitioned)',
        'pk': ['data_month', 'trip_id'],
        'fks': [
            {'column': 'pickup_date', 'references': 'dim_date.date_key', 'target': 'dim_date', 'role': 'Calendar date'},
            {'column': 'pickup_hour', 'references': 'dim_weather.hour_local', 'target': 'dim_weather', 'role': 'Hourly weather'},
            {'column': 'pickup_location_id', 'references': 'dim_zone.location_id', 'target': 'dim_zone', 'role': 'Pickup role'},
            {'column': 'dropoff_location_id', 'references': 'dim_zone.location_id', 'target': 'dim_zone', 'role': 'Drop-off role'},
        ],
        'derived_from': [],
        'description': 'Central partitioned fact table storing validated trip metrics, deterministic MD5 trip_id, and foreign keys to all dimensions.',
    },
    'dim_date': {
        'title': 'gold.dim_date',
        'kind': 'dimension',
        'badge': 'DIMENSION',
        'grain': 'One row per calendar date in loaded months',
        'pk': ['date_key'],
        'fks': [],
        'derived_from': [],
        'description': 'Calendar dimension with year, month, day_of_month, iso_weekday (1=Mon..7=Sun), and is_weekend flag.',
    },
    'dim_zone': {
        'title': 'gold.dim_zone',
        'kind': 'role_dimension',
        'badge': 'ROLE-PLAYING DIM',
        'grain': 'One row per NYC TLC taxi zone LocationID',
        'pk': ['location_id'],
        'fks': [],
        'derived_from': [],
        'description': 'Role-playing spatial dimension referenced twice by fact_trip (pickup_location_id and dropoff_location_id) without duplicating zone rows.',
    },
    'dim_weather': {
        'title': 'gold.dim_weather',
        'kind': 'dimension',
        'badge': 'DIMENSION',
        'grain': 'One row per America/New_York local hour',
        'pk': ['hour_local'],
        'fks': [],
        'derived_from': [],
        'description': 'Hourly Manhattan reference weather dimension with temperature_c, precipitation_mm, and DST-safe observation count.',
    },
    'agg_hourly_zone': {
        'title': 'gold.agg_hourly_zone',
        'kind': 'mart',
        'badge': 'GOLD MART',
        'grain': 'data_month + pickup_hour + pickup location_id',
        'pk': ['data_month', 'pickup_hour', 'location_id'],
        'fks': [
            {'column': 'pickup_hour', 'references': 'dim_weather.hour_local', 'target': 'dim_weather', 'role': 'Weather hour'},
            {'column': 'location_id', 'references': 'dim_zone.location_id', 'target': 'dim_zone', 'role': 'Pickup zone'},
        ],
        'derived_from': ['fact_trip'],
        'description': 'Pre-aggregated hourly pickup demand, revenue, base fare, distance, and duration mart built from fact_trip.',
    },
    'agg_daily_trips': {
        'title': 'gold.agg_daily_trips',
        'kind': 'mart',
        'badge': 'GOLD MART',
        'grain': 'data_month + pickup_date',
        'pk': ['data_month', 'pickup_date'],
        'fks': [
            {'column': 'pickup_date', 'references': 'dim_date.date_key', 'target': 'dim_date', 'role': 'Pickup date'},
        ],
        'derived_from': ['fact_trip'],
        'description': 'Daily trip counts, total revenue, average distance, and average duration reconciled against fact_trip.',
    },
    'agg_zone_revenue': {
        'title': 'gold.agg_zone_revenue',
        'kind': 'mart',
        'badge': 'GOLD MART',
        'grain': 'data_month + pickup location_id',
        'pk': ['data_month', 'location_id'],
        'fks': [
            {'column': 'location_id', 'references': 'dim_zone.location_id', 'target': 'dim_zone', 'role': 'Pickup zone'},
        ],
        'derived_from': ['fact_trip'],
        'description': 'Monthly pickup zone rollup with trip count, total revenue, and average base fare.',
    },
}


def _next_month(month_start: date) -> date:
    return (month_start.replace(day=28) + timedelta(days=4)).replace(day=1)


def _loaded_date_bounds(conn):
    row = conn.execute("""
        SELECT min(data_month) AS min_month, max(data_month) AS max_month
        FROM audit.pipeline_runs
        WHERE status = 'success'
    """).fetchone()
    if not row or row['min_month'] is None or row['max_month'] is None:
        return None, None
    return row['min_month'], _next_month(row['max_month'])


WEATHER_CONDITION_DEFS = [
    ('clear_mild', 'Clear / Mild Dry', '0 mm · > 5 °C'),
    ('cold_dry', 'Cold Dry', '0 mm · ≤ 5 °C'),
    ('light_rain', 'Light Rain', '0–2 mm · > 0 °C'),
    ('heavy_rain', 'Heavy Rain', '≥ 2 mm · > 0 °C'),
    ('snow_freezing', 'Snow / Freezing', '> 0 mm · ≤ 0 °C'),
]


def classify_weather_condition(temperature_c, precipitation_mm):
    temp = float(temperature_c)
    precip = float(precipitation_mm)
    if precip <= 0:
        return 'clear_mild' if temp > 5.0 else 'cold_dry'
    if temp <= 0.0:
        return 'snow_freezing'
    if precip < 2.0:
        return 'light_rain'
    return 'heavy_rain'


def summarize_weather_conditions(hourly):
    buckets = {
        key: {
            'key': key,
            'label': label,
            'criteria': criteria,
            'hours': 0,
            'trips': 0,
            'revenue': 0.0,
            'fares': 0.0,
            'distance': 0.0,
            'duration': 0.0,
            'temp_sum': 0.0,
            'precip_sum': 0.0,
        }
        for key, label, criteria in WEATHER_CONDITION_DEFS
    }
    for row in hourly:
        temp = float(row.get('temperature_c') or 0.0)
        precip = float(row.get('precipitation_mm') or 0.0)
        key = classify_weather_condition(temp, precip)
        b = buckets[key]
        b['hours'] += 1
        b['trips'] += int(row.get('trips') or 0)
        b['revenue'] += float(row.get('revenue') or 0.0)
        b['fares'] += float(row.get('fares') or 0.0)
        b['distance'] += float(row.get('distance') or 0.0)
        b['duration'] += float(row.get('duration') or 0.0)
        b['temp_sum'] += temp
        b['precip_sum'] += precip

    result = []
    for key, _, _ in WEATHER_CONDITION_DEFS:
        b = buckets[key]
        if b['hours'] == 0:
            continue
        hours = b['hours']
        trips = b['trips']
        revenue = b['revenue']
        fares = b['fares']
        extras = max(0.0, revenue - fares)
        duration = b['duration']
        distance = b['distance']
        result.append({
            'key': b['key'],
            'label': b['label'],
            'criteria': b['criteria'],
            'hours': hours,
            'trips': trips,
            'revenue': revenue,
            'fares': fares,
            'extras': extras,
            'trips_per_hour': trips / hours,
            'revenue_per_hour': revenue / hours,
            'avg_revenue_per_trip': (revenue / trips) if trips > 0 else 0.0,
            'avg_fare_per_trip': (fares / trips) if trips > 0 else 0.0,
            'avg_extras_per_trip': (extras / trips) if trips > 0 else 0.0,
            'extras_share_pct': ((extras / revenue) * 100.0) if revenue > 0 else 0.0,
            'avg_speed_mph': (distance / (duration / 60.0)) if duration > 0 else 0.0,
            'avg_duration_min': (duration / trips) if trips > 0 else 0.0,
            'avg_distance_mi': (distance / trips) if trips > 0 else 0.0,
            'avg_temp_c': b['temp_sum'] / hours,
            'avg_precip_mm': b['precip_sum'] / hours,
        })
    return result


def summarize_weather_groups(hourly):
    groups = {}
    for row in hourly:
        temperature = float(row['temperature_c'])
        lower = int(temperature // 5) * 5
        group = groups.setdefault(lower, {
            'temperature_band': f'{lower} to under {lower + 5} °C',
            'hours': 0,
            'trips': 0,
            'precipitation': 0.0,
        })
        group['hours'] += 1
        group['trips'] += int(row['trips'])
        group['precipitation'] += float(row['precipitation_mm'])
    return [
        dict(
            **group,
            trips_per_hour=group['trips'] / group['hours'],
            average_precipitation=group['precipitation'] / group['hours'],
        )
        for _, group in sorted(groups.items(), key=lambda item: item[0])
    ]


def _parse_filters(start, end, param):
    borough = param('borough', '') or None
    zone_value = param('zone', '')
    zone = int(zone_value) if zone_value else None
    role = param('location_role', 'pickup')
    if role not in ('pickup', 'dropoff'):
        raise ValueError('Invalid location role')
    location_column = {'pickup': 'pickup_location_id', 'dropoff': 'dropoff_location_id'}[role]
    date_from = date.fromisoformat(param('date_from', start.isoformat()))
    date_to = date.fromisoformat(param('date_to', (end - timedelta(days=1)).isoformat()))
    if not start <= date_from <= date_to < end:
        raise ValueError('Date range is outside the loaded data range')
    weather = param('weather', 'all')
    if weather not in ('all', 'wet', 'dry'):
        raise ValueError('Invalid weather filter')
    hour_value = param('hour', '')
    hour = int(hour_value) if hour_value else None
    if hour is not None and not 0 <= hour <= 23:
        raise ValueError('Invalid hour filter')
    args = dict(
        start=start,
        end=end,
        date_from=date_from,
        date_to=date_to,
        month_from=date_from.replace(day=1),
        month_to=date_to.replace(day=1),
        borough=borough,
        zone=zone,
        weather=weather,
        hour=hour,
    )
    return role, location_column, args


def catalog(conn):
    months = conn.execute("""
        SELECT data_month, bool_or(status='success') AS has_gold,
               coalesce(min(source_kind) FILTER (WHERE status='success'), min(source_kind)) AS source_kind,
               to_char(data_month, 'YYYY-MM') AS month
        FROM audit.pipeline_runs GROUP BY data_month ORDER BY data_month DESC
    """).fetchall()
    gold_months = [m for m in months if m['has_gold']]
    if gold_months:
        min_m = min(m['data_month'] for m in gold_months)
        max_m = max(m['data_month'] for m in gold_months)
        max_date = (_next_month(max_m) - timedelta(days=1)).isoformat()
        date_bounds = {
            'min_date': min_m.isoformat(),
            'max_date': max_date,
            'default_from': max_m.isoformat(),
            'default_to': max_date,
            'loaded_months': sorted(m['month'] for m in gold_months),
        }
    else:
        date_bounds = None
    return dict(
        months=months,
        date_bounds=date_bounds,
        zones=conn.execute('SELECT location_id, borough, zone_name FROM gold.dim_zone ORDER BY borough, zone_name').fetchall(),
    )


def analytics(conn, start, end, param, distance_only=False):
    role, location_column, args = _parse_filters(start, end, param)
    zone_filter = """
        AND (%(borough)s::text IS NULL OR z.borough=%(borough)s)
        AND (%(zone)s::integer IS NULL OR z.location_id=%(zone)s)
    """
    weather_filter = """
        AND (%(hour)s::integer IS NULL OR extract(hour FROM w.hour_local)=%(hour)s)
        AND (%(weather)s='all' OR (w.precipitation_mm>0)=(%(weather)s='wet'))
    """
    if distance_only:
        return conn.execute(sql.SQL("""
            SELECT width_bucket(t.trip_distance, ARRAY[0,1,3,5,10,20]) AS band,
                   count(*) AS trips,
                   avg(t.fare_amount) AS average_fare,
                   avg(t.total_amount) AS average_total,
                   avg(t.trip_distance) AS average_distance,
                   avg(t.duration_minutes) AS average_duration,
                   sum(t.fare_amount) / nullif(sum(t.trip_distance), 0) AS fare_per_mile
            FROM gold.fact_trip t
            JOIN gold.dim_zone z ON z.location_id=t.{location}
            JOIN gold.dim_weather w ON w.hour_local=t.pickup_hour
            WHERE t.data_month BETWEEN %(month_from)s AND %(month_to)s
              AND t.pickup_date BETWEEN %(date_from)s AND %(date_to)s
        """).format(location=sql.Identifier(location_column)) +
            sql.SQL(zone_filter + weather_filter + ' GROUP BY 1 ORDER BY 1'), args).fetchall()

    needs_duration_fallback = False
    if role == 'pickup':
        needs_duration_fallback = bool(conn.execute("""
            SELECT EXISTS(
                SELECT 1 FROM gold.agg_hourly_zone
                WHERE data_month BETWEEN %(month_from)s AND %(month_to)s
                  AND trip_count > 0 AND total_duration = 0
            ) AS needs
        """, args).fetchone()['needs'])

    if role == 'pickup':
        demand_source = """
            SELECT a.pickup_hour AS hour_local, sum(a.trip_count) AS trips,
                   sum(a.total_revenue) AS revenue, sum(a.total_fare) AS fares,
                   sum(a.total_distance) AS distance, sum(a.total_duration) AS duration
            FROM gold.agg_hourly_zone a JOIN gold.dim_zone z USING (location_id)
            WHERE a.data_month BETWEEN %(month_from)s AND %(month_to)s
              AND a.pickup_hour >= %(date_from)s AND a.pickup_hour < %(date_to)s + interval '1 day'
        """
    else:
        demand_source = """
            SELECT t.pickup_hour AS hour_local, count(*) AS trips,
                   sum(t.total_amount) AS revenue, sum(t.fare_amount) AS fares,
                   sum(t.trip_distance) AS distance, sum(t.duration_minutes) AS duration
            FROM gold.fact_trip t JOIN gold.dim_zone z ON z.location_id=t.dropoff_location_id
            WHERE t.data_month BETWEEN %(month_from)s AND %(month_to)s
              AND t.pickup_date BETWEEN %(date_from)s AND %(date_to)s
        """
    duration_source = ("""
        SELECT t.pickup_hour AS hour_local, sum(t.duration_minutes) AS duration
        FROM gold.fact_trip t JOIN gold.dim_zone z ON z.location_id=t.{location}
        JOIN gold.dim_weather w ON w.hour_local=t.pickup_hour
        WHERE t.data_month BETWEEN %(month_from)s AND %(month_to)s
          AND t.pickup_date BETWEEN %(date_from)s AND %(date_to)s
    """.format(location=location_column) if (role == 'pickup' and needs_duration_fallback) else """
        SELECT NULL::timestamp AS hour_local, 0::double precision AS duration
        FROM gold.dim_zone z JOIN gold.dim_weather w ON FALSE WHERE FALSE
    """)
    hourly = conn.execute(sql.SQL("""
        WITH demand AS (
            {demand}
    """).format(demand=sql.SQL(demand_source)) +
        sql.SQL(zone_filter) + sql.SQL("""
            GROUP BY 1
        ), actual_duration AS (
            {duration_source}
    """).format(duration_source=sql.SQL(duration_source)) +
        sql.SQL(zone_filter + weather_filter) + sql.SQL("""
            GROUP BY 1
        )
        SELECT w.hour_local, extract(isodow FROM w.hour_local)::integer AS iso_weekday,
               w.temperature_c, w.precipitation_mm, (w.precipitation_mm>0) AS wet,
               w.observations, coalesce(d.trips,0)::bigint AS trips,
               coalesce(d.revenue,0) AS revenue, coalesce(d.fares,0) AS fares,
               coalesce(d.distance,0) AS distance,
               coalesce(nullif(d.duration, 0), ad.duration, 0) AS duration
        FROM gold.dim_weather w LEFT JOIN demand d ON d.hour_local=w.hour_local
        LEFT JOIN actual_duration ad ON ad.hour_local=w.hour_local
        WHERE w.hour_local >= %(date_from)s AND w.hour_local < %(date_to)s + interval '1 day'
    """) + sql.SQL(weather_filter + ' ORDER BY w.hour_local'), args).fetchall()

    if role == 'pickup':
        zone_source = """
            SELECT a.location_id, sum(a.trip_count)::bigint AS trips,
                   sum(a.total_revenue) AS revenue, sum(a.total_fare) AS fares,
                   sum(a.total_distance) AS distance, sum(a.total_duration) AS duration
            FROM gold.agg_hourly_zone a JOIN gold.dim_weather w ON w.hour_local=a.pickup_hour
            WHERE a.data_month BETWEEN %(month_from)s AND %(month_to)s
              AND a.pickup_hour >= %(date_from)s AND a.pickup_hour < %(date_to)s + interval '1 day'
        """
    else:
        zone_source = """
            SELECT t.dropoff_location_id AS location_id, count(*)::bigint AS trips,
                   sum(t.total_amount) AS revenue, sum(t.fare_amount) AS fares,
                   sum(t.trip_distance) AS distance, sum(t.duration_minutes) AS duration
            FROM gold.fact_trip t JOIN gold.dim_weather w ON w.hour_local=t.pickup_hour
            WHERE t.data_month BETWEEN %(month_from)s AND %(month_to)s
              AND t.pickup_date BETWEEN %(date_from)s AND %(date_to)s
        """
    zone_duration_source = ("""
        SELECT t.{location} AS location_id, sum(t.duration_minutes) AS duration
        FROM gold.fact_trip t JOIN gold.dim_zone z ON z.location_id=t.{location}
        JOIN gold.dim_weather w ON w.hour_local=t.pickup_hour
        WHERE t.data_month BETWEEN %(month_from)s AND %(month_to)s
          AND t.pickup_date BETWEEN %(date_from)s AND %(date_to)s
    """.format(location=location_column) if (role == 'pickup' and needs_duration_fallback) else """
        SELECT NULL::integer AS location_id, 0::double precision AS duration
        FROM gold.dim_zone z JOIN gold.dim_weather w ON FALSE WHERE FALSE
    """)
    zones = conn.execute(sql.SQL("""
        WITH metrics AS (
            {zone_source}
    """).format(zone_source=sql.SQL(zone_source)) +
        sql.SQL(weather_filter + """
            GROUP BY 1
        ), actual_duration AS (
            {duration_source}
    """).format(duration_source=sql.SQL(zone_duration_source)) +
        sql.SQL(zone_filter + weather_filter) + sql.SQL("""
            GROUP BY 1
        )
        SELECT z.location_id, z.zone_name, z.borough, m.trips, m.revenue,
               m.fares / nullif(m.trips, 0) AS average_fare,
               m.distance / nullif(m.trips, 0) AS average_distance,
               coalesce(nullif(m.duration, 0), ad.duration) / nullif(m.trips, 0) AS average_duration,
               m.fares, m.distance, coalesce(nullif(m.duration, 0), ad.duration, 0) AS duration
        FROM metrics m JOIN gold.dim_zone z USING (location_id)
        LEFT JOIN actual_duration ad USING (location_id) WHERE TRUE
    """) + sql.SQL(zone_filter) + sql.SQL("""
        ORDER BY trips DESC, location_id
    """), args).fetchall()

    weather_groups = summarize_weather_groups(hourly)
    weather_conditions = summarize_weather_conditions(hourly)
    return dict(hourly=hourly, zones=zones, weather_groups=weather_groups, weather_conditions=weather_conditions)


def transport_corridors(conn, start, end, param):
    role, _, args = _parse_filters(start, end, param)
    role_alias = sql.Identifier('pu' if role == 'pickup' else 'dof')
    filter_sql = sql.SQL("""
        AND (%(borough)s::text IS NULL OR {alias}.borough=%(borough)s)
        AND (%(zone)s::integer IS NULL OR {alias}.location_id=%(zone)s)
        AND (%(hour)s::integer IS NULL OR extract(hour FROM w.hour_local)=%(hour)s)
        AND (%(weather)s='all' OR (w.precipitation_mm>0)=(%(weather)s='wet'))
    """).format(alias=role_alias)

    base_from = sql.SQL("""
        FROM gold.fact_trip t
        JOIN gold.dim_zone pu ON pu.location_id = t.pickup_location_id
        JOIN gold.dim_zone dof ON dof.location_id = t.dropoff_location_id
        JOIN gold.dim_weather w ON w.hour_local = t.pickup_hour
        WHERE t.data_month BETWEEN %(month_from)s AND %(month_to)s
          AND t.pickup_date BETWEEN %(date_from)s AND %(date_to)s
    """) + filter_sql

    top_corridors = conn.execute(sql.SQL("""
        SELECT pu.zone_name AS pickup_zone, dof.zone_name AS dropoff_zone,
               pu.borough AS pickup_borough, dof.borough AS dropoff_borough,
               count(*)::bigint AS trips,
               avg(t.trip_distance) AS avg_distance,
               avg(t.duration_minutes) AS avg_duration,
               sum(t.trip_distance) / nullif(sum(t.duration_minutes) / 60.0, 0) AS avg_speed_mph
    """) + base_from + sql.SQL("""
        GROUP BY 1, 2, 3, 4
        ORDER BY trips DESC, pickup_zone, dropoff_zone
        LIMIT 12
    """), args).fetchall()

    borough_flows = conn.execute(sql.SQL("""
        SELECT pu.borough AS pickup_borough, dof.borough AS dropoff_borough,
               (pu.borough = dof.borough) AS same_borough,
               count(*)::bigint AS trips,
               avg(t.trip_distance) AS avg_distance,
               avg(t.duration_minutes) AS avg_duration
    """) + base_from + sql.SQL("""
        GROUP BY 1, 2, 3
        ORDER BY trips DESC, pickup_borough, dropoff_borough
        LIMIT 12
    """), args).fetchall()

    passengers = conn.execute(sql.SQL("""
        SELECT CASE
                 WHEN t.passenger_count IS NULL THEN 'Unrecorded'
                 WHEN t.passenger_count = 0 THEN '0 passengers'
                 WHEN t.passenger_count = 1 THEN '1 passenger'
                 WHEN t.passenger_count = 2 THEN '2 passengers'
                 WHEN t.passenger_count = 3 THEN '3 passengers'
                 ELSE '4+ passengers'
               END AS group_label,
               CASE
                 WHEN t.passenger_count IS NULL THEN 99
                 WHEN t.passenger_count >= 4 THEN 4
                 ELSE t.passenger_count
               END AS sort_order,
               count(*)::bigint AS trips,
               avg(t.trip_distance) AS avg_distance,
               avg(t.duration_minutes) AS avg_duration
    """) + base_from + sql.SQL("""
        GROUP BY 1, 2
        ORDER BY sort_order
    """), args).fetchall()

    return dict(top_corridors=top_corridors, borough_flows=borough_flows, passengers=passengers)


def business_economics(conn, start, end, param):
    _, location_column, args = _parse_filters(start, end, param)
    zone_filter = """
        AND (%(borough)s::text IS NULL OR z.borough=%(borough)s)
        AND (%(zone)s::integer IS NULL OR z.location_id=%(zone)s)
    """
    weather_filter = """
        AND (%(hour)s::integer IS NULL OR extract(hour FROM w.hour_local)=%(hour)s)
        AND (%(weather)s='all' OR (w.precipitation_mm>0)=(%(weather)s='wet'))
    """
    filtered_from = sql.SQL("""
        FROM gold.fact_trip t
        JOIN gold.dim_zone z ON z.location_id = t.{location}
        JOIN gold.dim_weather w ON w.hour_local = t.pickup_hour
        WHERE t.data_month BETWEEN %(month_from)s AND %(month_to)s
          AND t.pickup_date BETWEEN %(date_from)s AND %(date_to)s
    """).format(location=sql.Identifier(location_column)) + sql.SQL(zone_filter + weather_filter)

    raw_payments = conn.execute(sql.SQL("""
        SELECT coalesce(t.payment_type, 0)::integer AS payment_code,
               count(*)::bigint AS trips,
               sum(t.total_amount) AS revenue,
               sum(t.fare_amount) AS fares,
               sum(coalesce(t.tip_amount, 0)) AS tips,
               avg(t.fare_amount) AS avg_fare,
               avg(coalesce(t.tip_amount, 0)) AS avg_tip,
               avg(t.total_amount) AS avg_total
    """) + filtered_from + sql.SQL(' GROUP BY 1 ORDER BY trips DESC'), args).fetchall()

    payment_types = [
        dict(row, payment_label=PAYMENT_LABELS.get(int(row['payment_code']), f"Type {row['payment_code']}"))
        for row in raw_payments
    ]

    raw_brackets = conn.execute(sql.SQL("""
        SELECT CASE
                 WHEN coalesce(t.tip_amount, 0) <= 0 THEN 1
                 WHEN coalesce(t.tip_amount, 0) / nullif(t.fare_amount, 0) < 0.10 THEN 2
                 WHEN coalesce(t.tip_amount, 0) / nullif(t.fare_amount, 0) < 0.20 THEN 3
                 WHEN coalesce(t.tip_amount, 0) / nullif(t.fare_amount, 0) < 0.30 THEN 4
                 ELSE 5
               END AS bracket_id,
               count(*)::bigint AS trips,
               sum(t.total_amount) AS revenue,
               avg(t.total_amount) AS avg_total,
               avg(coalesce(t.tip_amount, 0)) AS avg_tip
    """) + filtered_from + sql.SQL(' GROUP BY 1 ORDER BY 1'), args).fetchall()

    tip_brackets = [
        dict(row, bracket=TIP_BRACKET_LABELS.get(int(row['bracket_id']), 'Other'))
        for row in raw_brackets
    ]

    borough_comparison = conn.execute(sql.SQL("""
        WITH pu_agg AS (
            SELECT pu.borough, count(*)::bigint AS pickup_trips, sum(t.total_amount) AS pickup_revenue
            FROM gold.fact_trip t
            JOIN gold.dim_zone pu ON pu.location_id = t.pickup_location_id
            JOIN gold.dim_weather w ON w.hour_local = t.pickup_hour
            WHERE t.data_month BETWEEN %(month_from)s AND %(month_to)s
              AND t.pickup_date BETWEEN %(date_from)s AND %(date_to)s
        """) + sql.SQL(weather_filter) + sql.SQL("""
            GROUP BY 1
        ),
        do_agg AS (
            SELECT dof.borough, count(*)::bigint AS dropoff_trips, sum(t.total_amount) AS dropoff_revenue
            FROM gold.fact_trip t
            JOIN gold.dim_zone dof ON dof.location_id = t.dropoff_location_id
            JOIN gold.dim_weather w ON w.hour_local = t.pickup_hour
            WHERE t.data_month BETWEEN %(month_from)s AND %(month_to)s
              AND t.pickup_date BETWEEN %(date_from)s AND %(date_to)s
        """) + sql.SQL(weather_filter) + sql.SQL("""
            GROUP BY 1
        )
        SELECT coalesce(p.borough, d.borough) AS borough,
               coalesce(p.pickup_trips, 0)::bigint AS pickup_trips,
               coalesce(d.dropoff_trips, 0)::bigint AS dropoff_trips,
               coalesce(p.pickup_revenue, 0) AS pickup_revenue,
               coalesce(d.dropoff_revenue, 0) AS dropoff_revenue
        FROM pu_agg p FULL OUTER JOIN do_agg d USING (borough)
        ORDER BY greatest(coalesce(p.pickup_revenue, 0), coalesce(d.dropoff_revenue, 0)) DESC
    """), args).fetchall()

    return dict(
        payment_types=payment_types,
        tip_brackets=tip_brackets,
        borough_comparison=borough_comparison,
    )


def _strip_bronze_sha(files):
    if not files:
        return []
    return [{k: v for k, v in item.items() if k != 'sha256'} for item in files]


def pipeline(conn, month, run_id, reason, page=1):
    runs = conn.execute("""
        SELECT run_id, status, source_kind, started_at, finished_at, rows_read, rows_loaded, rows_rejected
        FROM audit.pipeline_runs WHERE data_month=%s ORDER BY run_id DESC LIMIT 30
    """, (month,)).fetchall()
    if run_id < 0 or page < 1:
        raise ValueError('Invalid run or page')
    if not run_id:
        run_id = next((r['run_id'] for r in runs if r['status'] == 'success'), runs[0]['run_id'] if runs else 0)
    run = conn.execute("""
        SELECT run_id, status, source_kind, started_at, finished_at, rows_read, rows_loaded, rows_rejected, bronze_files, preview
        FROM audit.pipeline_runs WHERE data_month=%s AND run_id=%s
    """, (month, run_id)).fetchone()
    if run is not None:
        run = dict(run)
        if run.get('bronze_files') is not None:
            run['bronze_files'] = _strip_bronze_sha(run['bronze_files'])
    result = dict(runs=runs, run=run, reasons=[], rejected=[], page=1, total_pages=1, total_rows=0)
    if run and run['bronze_files'] is not None:
        result['reasons'] = conn.execute("""
            SELECT reason, records FROM quarantine.rejection_summary WHERE run_id=%s ORDER BY records DESC, reason
        """, (run_id,)).fetchall()
        total_rows = (
            next((int(r['records']) for r in result['reasons'] if r['reason'] == reason), 0)
            if reason else sum(int(r['records']) for r in result['reasons'])
        )
        total_pages = max(1, (total_rows + 19) // 20)
        current_page = min(page, total_pages)
        offset = (current_page - 1) * 20
        result['rejected'] = conn.execute("""
            SELECT source_row, reason, raw_record FROM quarantine.rejected_trip
            WHERE run_id=%s AND (%s::text IS NULL OR reason=%s)
            ORDER BY source_row LIMIT 20 OFFSET %s
        """, (run_id, reason, reason, offset)).fetchall()
        result['page'] = current_page
        result['total_pages'] = total_pages
        result['total_rows'] = total_rows
    return result


def dataset(conn, name, start, end, page=1):
    if name not in DATASETS or not 1 <= page < 10**8:
        raise ValueError('Invalid table or page')
    if name == 'dim_zone':
        count_args = ()
    elif name in ('dim_date', 'dim_weather'):
        count_args = (start, end)
    else:
        count_args = (start,)
    total_rows = int(conn.execute(DATASET_COUNTS[name], count_args).fetchone()['total'])
    total_pages = max(1, (total_rows + 24) // 25)
    current_page = min(page, total_pages)
    offset = (current_page - 1) * 25
    args = (*count_args, offset)
    rows = conn.execute(DATASETS[name], args).fetchall()
    return dict(table=name, rows=rows, page=current_page, total_pages=total_pages, total_rows=total_rows)


def warehouse_summary(conn, start, end):
    columns_by_table = {}
    col_rows = conn.execute("""
        SELECT table_name, column_name, data_type, is_nullable
        FROM information_schema.columns
        WHERE table_schema = 'gold'
        ORDER BY table_name, ordinal_position
    """).fetchall()
    for col in col_rows:
        columns_by_table.setdefault(col['table_name'], []).append({
            'name': col['column_name'],
            'type': col['data_type'],
            'nullable': col['is_nullable'] == 'YES',
        })

    tables = {}
    for name, meta in STAR_SCHEMA_TABLES.items():
        if name == 'dim_zone':
            count_args = ()
        elif name in ('dim_date', 'dim_weather'):
            count_args = (start, end)
        else:
            count_args = (start,)
        row_count = int(conn.execute(DATASET_COUNTS[name], count_args).fetchone()['total'])
        tables[name] = {
            **meta,
            'name': name,
            'row_count': row_count,
            'columns': columns_by_table.get(name, []),
        }

    reconciliation = conn.execute("""
        SELECT 'fact_trip' AS table_name, count(*)::bigint AS trip_count, coalesce(sum(total_amount), 0) AS total_revenue
        FROM gold.fact_trip WHERE data_month = %s
        UNION ALL
        SELECT 'agg_hourly_zone', coalesce(sum(trip_count), 0)::bigint, coalesce(sum(total_revenue), 0)
        FROM gold.agg_hourly_zone WHERE data_month = %s
        UNION ALL
        SELECT 'agg_daily_trips', coalesce(sum(trip_count), 0)::bigint, coalesce(sum(total_revenue), 0)
        FROM gold.agg_daily_trips WHERE data_month = %s
        UNION ALL
        SELECT 'agg_zone_revenue', coalesce(sum(trip_count), 0)::bigint, coalesce(sum(total_revenue), 0)
        FROM gold.agg_zone_revenue WHERE data_month = %s
    """, (start, start, start, start)).fetchall()

    partitions = conn.execute("""
        SELECT to_char(data_month, 'YYYY-MM') AS month,
               sum(trip_count)::bigint AS trips,
               coalesce(sum(total_revenue), 0) AS revenue,
               count(*)::integer AS days
        FROM gold.agg_daily_trips
        GROUP BY data_month
        ORDER BY data_month
    """).fetchall()

    return dict(
        tables=tables,
        reconciliation=reconciliation,
        partitions=partitions,
    )


class Handler(BaseHTTPRequestHandler):
    def send_body(self, status, body, kind, extra_headers=None, cache_control='no-store'):
        self.send_response(status)
        self.send_header('Content-Type', f'{kind}; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', cache_control)
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header(
            'Content-Security-Policy',
            "default-src 'self'; "
            "img-src 'self' data: https://server.arcgisonline.com https://services.arcgisonline.com; "
            "style-src 'self' 'unsafe-inline'; "
            "frame-ancestors 'none'; object-src 'none'",
        )
        if extra_headers:
            for header_name, header_value in extra_headers:
                self.send_header(header_name, header_value)
        self.end_headers()
        self.wfile.write(body)

    def send_json(self, status, data, extra_headers=None):
        self.send_body(status, json.dumps(data, default=str, allow_nan=False).encode(), 'application/json', extra_headers)

    def _read_json_body(self):
        raw_len = self.headers.get('Content-Length')
        if not raw_len:
            return {}
        length = int(raw_len)
        if length < 0 or length > 8192:
            raise ValueError('Invalid request body size')
        if length == 0:
            return {}
        raw = self.rfile.read(length)
        return json.loads(raw.decode('utf-8'))

    def do_POST(self):
        url = urlsplit(self.path)
        try:
            if url.path == '/api/auth/login':
                body = self._read_json_body()
                username = body.get('username', '')
                password = body.get('password', '')
                user = verify_credentials(username, password)
                if user is None:
                    self.send_json(401, {'error': 'Invalid username or password.'})
                    return
                token = create_session_token(user)
                cookie = f'{SESSION_COOKIE_NAME}={token}; Path=/; HttpOnly; SameSite=Lax; Max-Age={DEFAULT_SESSION_TTL}'
                self.send_json(200, {'authenticated': True, 'user': user}, extra_headers=[('Set-Cookie', cookie)])
                return
            if url.path == '/api/auth/logout':
                cookie = f'{SESSION_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0'
                self.send_json(200, {'authenticated': False}, extra_headers=[('Set-Cookie', cookie)])
                return
            self.send_json(404, {'error': 'Endpoint not found'})
        except (ValueError, json.JSONDecodeError):
            self.send_json(400, {'error': 'Malformed JSON request.'})
        except (BrokenPipeError, ConnectionResetError):
            return

    def do_GET(self):
        url = urlsplit(self.path)
        if url.path in STATIC_ASSETS:
            filename, kind = STATIC_ASSETS[url.path]
            cache = 'public, max-age=3600' if url.path.startswith('/assets/') else 'no-store'
            self.send_body(200, (BASE_DIR / 'dashboard' / filename).read_bytes(), kind, cache_control=cache)
            return
        if url.path in SPA_ENTRY_PATHS:
            self.send_body(200, (BASE_DIR / 'dashboard' / 'index.html').read_bytes(), 'text/html')
            return
        if url.path == '/api/health':
            self.send_json(200, {'status': 'ok'})
            return
        if url.path == '/api/auth/me':
            user = get_session_user(self.headers)
            if user is None:
                self.send_json(200, {'authenticated': False, 'demo_accounts': public_demo_accounts()})
            else:
                self.send_json(200, {'authenticated': True, 'user': user})
            return
        if url.path not in API_ROUTES:
            self.send_json(404, {'error': 'Endpoint not found'})
            return

        user = get_session_user(self.headers)
        authorized, auth_status, auth_message = is_api_authorized(user, url.path)
        if not authorized:
            self.send_json(auth_status, {'error': auth_message})
            return

        try:
            params = parse_qs(url.query, max_num_fields=12)

            def param(key, default):
                return params.get(key, [default])[0]

            with psycopg.connect(**connection_kwargs(), row_factory=dict_row) as conn:
                conn.execute('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
                conn.execute("SET LOCAL statement_timeout = '45s'")
                if url.path == '/api/catalog':
                    data = catalog(conn)
                elif url.path in ('/api/analytics', '/api/distance', '/api/transport/corridors', '/api/business/economics'):
                    month_param = param('month', '')
                    if month_param:
                        start = date.fromisoformat(validate_month_arg(month_param) + '-01')
                        end = _next_month(start)
                    else:
                        start, end = _loaded_date_bounds(conn)
                        if start is None:
                            raise ValueError('No loaded data months available')
                    if url.path == '/api/analytics':
                        data = analytics(conn, start, end, param)
                    elif url.path == '/api/distance':
                        data = analytics(conn, start, end, param, distance_only=True)
                    elif url.path == '/api/transport/corridors':
                        data = transport_corridors(conn, start, end, param)
                    else:
                        data = business_economics(conn, start, end, param)
                else:
                    start = date.fromisoformat(validate_month_arg(param('month', '')) + '-01')
                    end = _next_month(start)
                    if url.path == '/api/pipeline':
                        data = pipeline(conn, start, int(param('run', 0)), param('reason', None), int(param('page', 1)))
                    elif url.path == '/api/de/warehouse-summary':
                        data = warehouse_summary(conn, start, end)
                    else:
                        data = dataset(conn, param('table', 'fact_trip'), start, end, int(param('page', 1)))
            self.send_json(200, data)
        except (ValueError, OverflowError, psycopg.errors.NumericValueOutOfRange):
            self.send_json(400, {'error': 'Check the date range, month, filters and page parameters.'})
        except psycopg.Error:
            logging.exception('Dashboard query failed')
            self.send_json(503, {'error': 'Warehouse is unavailable or the query timed out. Try again.'})
        except (BrokenPipeError, ConnectionResetError):
            return


if __name__ == '__main__':
    print('NYC Taxi dashboard listening on port 8501', flush=True)
    ThreadingHTTPServer(('0.0.0.0', 8501), Handler).serve_forever()
