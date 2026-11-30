"""Role-based authentication and signed session tokens for the NYC Taxi platform."""
import base64
import hashlib
import hmac
import json
import os
import time
from http.cookies import SimpleCookie

SESSION_COOKIE_NAME = 'nyc_taxi_session'
DEFAULT_SESSION_TTL = 86400

ROLE_DEFINITIONS = {
    'transport': {
        'role': 'transport',
        'display_name': 'Transportation Analyst',
        'badge': 'Transport',
        'user_env': 'AUTH_TRANSPORT_USER',
        'pass_env': 'AUTH_TRANSPORT_PASSWORD',
        'default_user': 'transport',
        'default_pass': 'transport123',
        'home': '/transport/overview',
        'summary': 'Analyze trip demand by time, spatial OD corridors, fleet speed, and weather resilience.',
        'routes': [
            {
                'path': '/transport/overview',
                'label': 'Mobility Overview',
                'eyebrow': 'Transportation Analyst / Demand & Flow',
                'heading': 'Mobility demand & rush patterns',
            },
            {
                'path': '/transport/spatial',
                'label': 'Spatial & Corridors',
                'eyebrow': 'Transportation Analyst / Origin–Destination',
                'heading': 'Spatial demand & OD corridors',
            },
            {
                'path': '/transport/weather',
                'label': 'Weather Resilience',
                'eyebrow': 'Transportation Analyst / Weather & Traffic',
                'heading': 'Weather impact & traffic resilience',
            },
        ],
        'api_paths': frozenset({
            '/api/catalog',
            '/api/analytics',
            '/api/transport/corridors',
        }),
    },
    'business': {
        'role': 'business',
        'display_name': 'Business Analyst',
        'badge': 'Business',
        'user_env': 'AUTH_BUSINESS_USER',
        'pass_env': 'AUTH_BUSINESS_PASSWORD',
        'default_user': 'business',
        'default_pass': 'business123',
        'home': '/business/overview',
        'summary': 'Track fare vs tip revenue composition, zone yield efficiency, distance pricing, and payment mix.',
        'routes': [
            {
                'path': '/business/overview',
                'label': 'Revenue Overview',
                'eyebrow': 'Business Analyst / Revenue & Yield',
                'heading': 'Revenue composition & yield overview',
            },
            {
                'path': '/business/zones',
                'label': 'Zone & Market Yield',
                'eyebrow': 'Business Analyst / Location Economics',
                'heading': 'Zone revenue & market efficiency',
            },
            {
                'path': '/business/pricing',
                'label': 'Pricing, Distance & Tips',
                'eyebrow': 'Business Analyst / Fare Economics',
                'heading': 'Distance pricing, tips & payment mix',
            },
        ],
        'api_paths': frozenset({
            '/api/catalog',
            '/api/analytics',
            '/api/distance',
            '/api/business/economics',
        }),
    },
    'de': {
        'role': 'de',
        'display_name': 'Data Engineer',
        'badge': 'DE',
        'user_env': 'AUTH_DE_USER',
        'pass_env': 'AUTH_DE_PASSWORD',
        'default_user': 'de',
        'default_pass': 'de123',
        'home': '/de/pipeline',
        'summary': 'Monitor Medallion throughput, Quarantine rejection diagnostics, and explore the Gold Star Schema.',
        'routes': [
            {
                'path': '/de/pipeline',
                'label': 'Medallion Pipeline',
                'eyebrow': 'Data Engineer / Batch Orchestration',
                'heading': 'Medallion pipeline & run monitor',
            },
            {
                'path': '/de/quality',
                'label': 'Quarantine & Quality',
                'eyebrow': 'Data Engineer / Data Quality',
                'heading': 'Quarantine diagnostics & rule failures',
            },
            {
                'path': '/de/warehouse',
                'label': 'Gold Star Schema',
                'eyebrow': 'Data Engineer / PostgreSQL Warehouse',
                'heading': 'Interactive Gold star schema',
            },
        ],
        'api_paths': frozenset({
            '/api/catalog',
            '/api/pipeline',
            '/api/gold',
            '/api/de/warehouse-summary',
        }),
    },
}

SPA_ROUTES = frozenset(
    route['path']
    for role_cfg in ROLE_DEFINITIONS.values()
    for route in role_cfg['routes']
)


def _session_secret() -> bytes:
    secret = os.getenv('WEB_SESSION_SECRET', 'nyc-taxi-session-secret-2026')
    return secret.encode('utf-8')


def _role_credentials(role_cfg: dict) -> tuple[str, str]:
    username = os.getenv(role_cfg['user_env']) or role_cfg['default_user']
    password = os.getenv(role_cfg['pass_env']) or role_cfg['default_pass']
    return username, password


def _user_profile(role_key: str, username: str) -> dict:
    cfg = ROLE_DEFINITIONS[role_key]
    return {
        'username': username,
        'role': cfg['role'],
        'display_name': cfg['display_name'],
        'badge': cfg['badge'],
        'home': cfg['home'],
        'routes': [dict(route) for route in cfg['routes']],
    }


def verify_credentials(username: str, password: str) -> dict | None:
    """Validate username and password using constant-time comparison."""
    if not isinstance(username, str) or not isinstance(password, str):
        return None
    clean_user = username.strip()
    if not clean_user or not password:
        return None
    for role_key, cfg in ROLE_DEFINITIONS.items():
        expected_user, expected_pass = _role_credentials(cfg)
        user_ok = hmac.compare_digest(clean_user.encode('utf-8'), expected_user.encode('utf-8'))
        pass_ok = hmac.compare_digest(password.encode('utf-8'), expected_pass.encode('utf-8'))
        if user_ok and pass_ok:
            return _user_profile(role_key, expected_user)
    return None


def _b64url_encode(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b'=').decode('ascii')


def _b64url_decode(encoded: str) -> bytes:
    padding = '=' * (-len(encoded) % 4)
    return base64.urlsafe_b64decode(encoded + padding)


def create_session_token(user: dict, ttl_seconds: int = DEFAULT_SESSION_TTL) -> str:
    """Create an HMAC-SHA256 signed session token for an authenticated user."""
    payload = {
        'username': user['username'],
        'role': user['role'],
        'exp': int(time.time()) + int(ttl_seconds),
    }
    payload_bytes = json.dumps(payload, separators=(',', ':'), sort_keys=True).encode('utf-8')
    payload_b64 = _b64url_encode(payload_bytes)
    sig = hmac.new(_session_secret(), payload_b64.encode('ascii'), hashlib.sha256).digest()
    return f'{payload_b64}.{_b64url_encode(sig)}'


def verify_session_token(token: str) -> dict | None:
    """Verify session token signature and expiration; return user profile or None."""
    if not token or not isinstance(token, str) or '.' not in token:
        return None
    try:
        payload_b64, sig_b64 = token.split('.', 1)
        expected_sig = hmac.new(_session_secret(), payload_b64.encode('ascii'), hashlib.sha256).digest()
        provided_sig = _b64url_decode(sig_b64)
        if not hmac.compare_digest(expected_sig, provided_sig):
            return None
        payload = json.loads(_b64url_decode(payload_b64).decode('utf-8'))
        if int(payload.get('exp', 0)) <= int(time.time()):
            return None
        role_key = payload.get('role')
        if role_key not in ROLE_DEFINITIONS:
            return None
        expected_user, _ = _role_credentials(ROLE_DEFINITIONS[role_key])
        if payload.get('username') != expected_user:
            return None
        return _user_profile(role_key, expected_user)
    except (ValueError, TypeError, json.JSONDecodeError):
        return None


def get_session_user(headers) -> dict | None:
    """Extract and verify the session cookie from HTTP request headers."""
    cookie_header = headers.get('Cookie') if headers else None
    if not cookie_header:
        return None
    cookie = SimpleCookie()
    try:
        cookie.load(cookie_header)
    except Exception:
        return None
    morsel = cookie.get(SESSION_COOKIE_NAME)
    if morsel is None:
        return None
    return verify_session_token(morsel.value)


def is_api_authorized(user: dict | None, api_path: str) -> tuple[bool, int, str]:
    """Check whether the user is authenticated and permitted to call api_path."""
    if user is None:
        return False, 401, 'Authentication required. Please sign in.'
    cfg = ROLE_DEFINITIONS.get(user.get('role'))
    if cfg is None or api_path not in cfg['api_paths']:
        return False, 403, f"Access denied for role {user.get('display_name', 'Unknown')}."
    return True, 200, ''


def public_demo_accounts() -> list[dict]:
    """Return role selector metadata for the login view without exposing custom secrets."""
    accounts = []
    for role_key, cfg in ROLE_DEFINITIONS.items():
        expected_user, expected_pass = _role_credentials(cfg)
        uses_default_pass = expected_pass == cfg['default_pass']
        accounts.append({
            'role': role_key,
            'display_name': cfg['display_name'],
            'badge': cfg['badge'],
            'username': expected_user,
            'default_password': cfg['default_pass'] if uses_default_pass else None,
            'home': cfg['home'],
            'summary': cfg['summary'],
            'route_labels': [r['label'] for r in cfg['routes']],
        })
    return accounts
