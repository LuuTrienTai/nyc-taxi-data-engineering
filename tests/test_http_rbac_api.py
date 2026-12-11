"""End-to-end HTTP server tests for RBAC auth, session cookies, security headers, and routing."""
import json
import threading
import unittest
from http.server import ThreadingHTTPServer
from unittest.mock import MagicMock, patch
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from src.dashboard import Handler


class HttpRbacApiTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        cls.port = cls.server.server_address[1]
        cls.base_url = f'http://127.0.0.1:{cls.port}'
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join(timeout=5)

    def _request(self, method, path, body=None, cookie=None):
        headers = {}
        data = None
        if body is not None:
            data = body.encode('utf-8') if isinstance(body, str) else json.dumps(body).encode('utf-8')
            headers['Content-Type'] = 'application/json'
        if cookie:
            headers['Cookie'] = cookie
        req = Request(self.base_url + path, data=data, headers=headers, method=method)
        try:
            with urlopen(req, timeout=5) as resp:
                return resp.status, dict(resp.headers.items()), resp.read()
        except HTTPError as err:
            return err.code, dict(err.headers.items()), err.read()

    def _login(self, username, password):
        status, headers, raw = self._request('POST', '/api/auth/login', {'username': username, 'password': password})
        set_cookie = headers.get('Set-Cookie', '')
        cookie_pair = set_cookie.split(';', 1)[0] if set_cookie else ''
        return status, headers, json.loads(raw.decode('utf-8')), cookie_pair

    def test_health_and_security_headers(self):
        status, headers, raw = self._request('GET', '/api/health')
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(raw.decode('utf-8')), {'status': 'ok'})
        self.assertEqual(headers.get('X-Content-Type-Options'), 'nosniff')
        self.assertIn("frame-ancestors 'none'", headers.get('Content-Security-Policy', ''))
        self.assertEqual(headers.get('Cache-Control'), 'no-store')

    def test_unauthenticated_api_returns_401_and_auth_me_lists_demo_accounts(self):
        status, _, raw = self._request('GET', '/api/catalog')
        self.assertEqual(status, 401)
        self.assertIn('Authentication required', json.loads(raw.decode('utf-8'))['error'])

        status, _, raw = self._request('GET', '/api/auth/me')
        self.assertEqual(status, 200)
        payload = json.loads(raw.decode('utf-8'))
        self.assertFalse(payload['authenticated'])
        roles = {acc['role'] for acc in payload['demo_accounts']}
        self.assertEqual(roles, {'transport', 'business', 'de'})

    def test_login_invalid_credentials_and_malformed_json(self):
        status, _, body, _ = self._login('transport', 'wrong-pass')
        self.assertEqual(status, 401)
        self.assertIn('Invalid username or password', body['error'])

        status, _, raw = self._request('POST', '/api/auth/login', body='{not-json')
        self.assertEqual(status, 400)
        self.assertIn('Malformed JSON', json.loads(raw.decode('utf-8'))['error'])

    def test_login_cookie_flags_cross_role_403_and_logout(self):
        # Login as Transportation Analyst
        status, headers, body, cookie = self._login('transport', 'transport123')
        self.assertEqual(status, 200)
        self.assertTrue(body['authenticated'])
        self.assertEqual(body['user']['role'], 'transport')
        set_cookie = headers.get('Set-Cookie', '')
        self.assertIn('HttpOnly', set_cookie)
        self.assertIn('SameSite=Lax', set_cookie)

        # /api/auth/me confirms session
        status, _, raw = self._request('GET', '/api/auth/me', cookie=cookie)
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(raw.decode('utf-8'))['user']['role'], 'transport')

        # Cross-role endpoints are blocked with 403
        for forbidden_path in ('/api/pipeline?month=2025-01', '/api/distance', '/api/de/warehouse-summary?month=2025-01'):
            status, _, raw = self._request('GET', forbidden_path, cookie=cookie)
            self.assertEqual(status, 403, msg=f'Expected 403 for transport on {forbidden_path}')
            self.assertIn('Access denied', json.loads(raw.decode('utf-8'))['error'])

        # Authorized endpoint succeeds (mocking DB connection)
        fake_conn = MagicMock()
        fake_conn.__enter__.return_value = fake_conn
        with patch('src.dashboard.psycopg.connect', return_value=fake_conn), \
                patch('src.dashboard.catalog', return_value={'months': [], 'date_bounds': None, 'zones': []}):
            status, _, raw = self._request('GET', '/api/catalog', cookie=cookie)
            self.assertEqual(status, 200)
            self.assertEqual(json.loads(raw.decode('utf-8'))['months'], [])

        # Logout clears cookie
        status, headers, raw = self._request('POST', '/api/auth/logout', cookie=cookie)
        self.assertEqual(status, 200)
        self.assertIn('Max-Age=0', headers.get('Set-Cookie', ''))

        # Tampered cookie is rejected with 401
        status, _, _ = self._request('GET', '/api/catalog', cookie='nyc_taxi_session=tampered.signature')
        self.assertEqual(status, 401)

    def test_de_and_business_role_boundaries(self):
        _, _, _, business_cookie = self._login('business', 'business123')
        status, _, _ = self._request('GET', '/api/transport/corridors', cookie=business_cookie)
        self.assertEqual(status, 403)
        status, _, _ = self._request('GET', '/api/gold?month=2025-01', cookie=business_cookie)
        self.assertEqual(status, 403)

        _, _, _, de_cookie = self._login('de', 'de123')
        status, _, _ = self._request('GET', '/api/analytics', cookie=de_cookie)
        self.assertEqual(status, 403)
        status, _, _ = self._request('GET', '/api/business/economics', cookie=de_cookie)
        self.assertEqual(status, 403)

    def test_spa_routes_and_404_endpoints(self):
        for route in ('/', '/login', '/transport/overview', '/business/pricing', '/de/warehouse'):
            status, headers, _ = self._request('GET', route)
            self.assertEqual(status, 200)
            self.assertIn('text/html', headers.get('Content-Type', ''))

        status, _, _ = self._request('GET', '/api/does-not-exist')
        self.assertEqual(status, 404)
        status, _, _ = self._request('POST', '/api/does-not-exist')
        self.assertEqual(status, 404)


if __name__ == '__main__':
    unittest.main()
