import json
import os
import time
import unittest
from pathlib import Path
from unittest.mock import patch

from src.auth import (
    ROLE_DEFINITIONS,
    SESSION_COOKIE_NAME,
    create_session_token,
    get_session_user,
    is_api_authorized,
    public_demo_accounts,
    verify_credentials,
    verify_session_token,
)

ROOT = Path(__file__).resolve().parent.parent


class AuthAndBronzeTests(unittest.TestCase):
    def test_verify_credentials_all_roles(self):
        for role_key, cfg in ROLE_DEFINITIONS.items():
            user = verify_credentials(cfg['default_user'], cfg['default_pass'])
            self.assertIsNotNone(user)
            self.assertEqual(user['role'], role_key)
            self.assertEqual(user['home'], cfg['home'])
        self.assertIsNone(verify_credentials('transport', 'wrong-password'))
        self.assertIsNone(verify_credentials('unknown', 'transport123'))
        self.assertIsNone(verify_credentials('', ''))

    def test_session_token_roundtrip_and_tamper_rejection(self):
        user = verify_credentials('de', 'de123')
        token = create_session_token(user, ttl_seconds=600)
        parsed = verify_session_token(token)
        self.assertEqual(parsed['role'], 'de')
        self.assertEqual(parsed['username'], 'de')

        payload_b64, sig_b64 = token.split('.', 1)
        tampered = f'{payload_b64}.AAAA{sig_b64[4:]}'
        self.assertIsNone(verify_session_token(tampered))

        expired = create_session_token(user, ttl_seconds=-10)
        self.assertIsNone(verify_session_token(expired))

    def test_get_session_user_from_cookie_header(self):
        user = verify_credentials('business', 'business123')
        token = create_session_token(user)
        headers = {'Cookie': f'other=1; {SESSION_COOKIE_NAME}={token}'}
        resolved = get_session_user(headers)
        self.assertIsNotNone(resolved)
        self.assertEqual(resolved['role'], 'business')
        self.assertIsNone(get_session_user({'Cookie': f'{SESSION_COOKIE_NAME}=bad.token'}))
        self.assertIsNone(get_session_user({}))

    def test_rbac_api_authorization_matrix(self):
        self.assertEqual(is_api_authorized(None, '/api/catalog')[:2], (False, 401))

        transport = verify_credentials('transport', 'transport123')
        business = verify_credentials('business', 'business123')
        de = verify_credentials('de', 'de123')

        self.assertTrue(is_api_authorized(transport, '/api/transport/corridors')[0])
        self.assertTrue(is_api_authorized(transport, '/api/analytics')[0])
        self.assertEqual(is_api_authorized(transport, '/api/distance')[:2], (False, 403))
        self.assertEqual(is_api_authorized(transport, '/api/pipeline')[:2], (False, 403))
        self.assertEqual(is_api_authorized(transport, '/api/gold')[:2], (False, 403))

        self.assertTrue(is_api_authorized(business, '/api/distance')[0])
        self.assertTrue(is_api_authorized(business, '/api/business/economics')[0])
        self.assertEqual(is_api_authorized(business, '/api/transport/corridors')[:2], (False, 403))
        self.assertEqual(is_api_authorized(business, '/api/de/warehouse-summary')[:2], (False, 403))

        self.assertTrue(is_api_authorized(de, '/api/pipeline')[0])
        self.assertTrue(is_api_authorized(de, '/api/gold')[0])
        self.assertTrue(is_api_authorized(de, '/api/de/warehouse-summary')[0])
        self.assertEqual(is_api_authorized(de, '/api/analytics')[:2], (False, 403))

    def test_custom_env_password_hides_default_hint(self):
        with patch.dict(os.environ, {'AUTH_DE_PASSWORD': 'custom-secret-value'}):
            self.assertIsNone(verify_credentials('de', 'de123'))
            self.assertIsNotNone(verify_credentials('de', 'custom-secret-value'))
            accounts = {a['role']: a for a in public_demo_accounts()}
            self.assertIsNone(accounts['de']['default_password'])

    def test_bronze_sha_removed(self):
        audit_path = ROOT / 'data' / 'bronze' / 'ingestion_audit.jsonl'
        if audit_path.exists():
            for line in audit_path.read_text(encoding='utf-8').splitlines():
                if line.strip():
                    entry = json.loads(line)
                    self.assertNotIn('sha256', entry)
        for rel in (
            'src/ingestion/taxi.py',
            'src/ingestion/weather.py',
            'src/verify.py',
            'dashboard/app.js',
            'dashboard/index.html',
        ):
            content = (ROOT / rel).read_text(encoding='utf-8')
            self.assertNotIn('sha256', content.lower(), msg=f'Unexpected sha256 reference in {rel}')

        pipeline_text = (ROOT / 'src/pipeline.py').read_text(encoding='utf-8')
        self.assertNotIn('def sha256', pipeline_text)
        self.assertNotIn("'sha256'", pipeline_text)
        self.assertNotIn('"sha256"', pipeline_text)


if __name__ == '__main__':
    unittest.main()
