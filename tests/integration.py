"""Opt-in HTTP integration suite against an EXISTING executable, isolated temporary DB.

Usage: python3 tests/integration.py --binary /absolute/path/to/exppenses
Never builds, installs or connects to a production service. Identity spoofing here
is intentional: the harness models the trusted local Tailscale reverse proxy.
"""
import argparse
import concurrent.futures
import csv
import http.client
import io
import json
import os
import pathlib
import socket
import subprocess
import tempfile
import time
import unittest
import urllib.parse

ROOT = pathlib.Path(__file__).resolve().parents[1]
ORIGIN = 'https://test.example.ts.net:8448'
USER = 'first@example.com'
BINARY = None


class Integration(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        with socket.socket() as sock:
            sock.bind(('127.0.0.1', 0))
            self.port = sock.getsockname()[1]
        self.env = {k: v for k, v in os.environ.items() if not k.startswith('EXPPENSES_')}
        self.env.update(EXPPENSES_USERS=f'{USER},second@example.com', EXPPENSES_NAME_1='Laia',
                        EXPPENSES_ORIGIN=ORIGIN, EXPPENSES_PORT=str(self.port),
                        EXPPENSES_DB=str(pathlib.Path(self.temp.name) / 'test.sqlite'),
                        EXPPENSES_WEB=str(ROOT / 'web'))
        self.log = open(pathlib.Path(self.temp.name) / 'server.log', 'w+')
        self.addCleanup(self.log.close)
        self.process = subprocess.Popen([BINARY], env=self.env, stdout=self.log, stderr=self.log)
        self.addCleanup(self.stop)
        for _ in range(100):
            if self.process.poll() is not None:
                self.log.seek(0)
                self.fail('Server exited: ' + self.log.read())
            try:
                if self.request('/health', user=None)[0] == 200:
                    break
            except (ConnectionError, OSError):
                time.sleep(.05)
        else:
            self.fail('Server did not start')
        self.tax = self.request('/api/taxonomy')[1]

    def stop(self):
        if self.process.poll() is None:
            self.process.terminate()
            try:
                self.process.wait(timeout=10)
            except subprocess.TimeoutExpired:
                self.process.kill()
                self.process.wait()
                raise AssertionError('Graceful SIGTERM shutdown timed out')

    def request(self, path, method='GET', data=None, user=USER, headers=None, raw=None):
        h = {}
        if user is not None:
            h['Tailscale-User-Login'] = user
        if data is not None or raw is not None:
            h.update({'Content-Type': 'application/json', 'Origin': ORIGIN, 'X-Exppenses-Request': '1'})
        if headers:
            for key, value in headers.items():
                if value is None:
                    h.pop(key, None)
                else:
                    h[key] = value
        conn = http.client.HTTPConnection('127.0.0.1', self.port, timeout=10)
        try:
            conn.request(method, path, body=raw if raw is not None else json.dumps(data) if data is not None else None, headers=h)
            res = conn.getresponse()
            body = res.read().decode('utf-8-sig')
            output = json.loads(body) if res.getheader('Content-Type', '').startswith('application/json') else body
            return res.status, output, dict(res.getheaders())
        finally:
            conn.close()

    def payload(self, **changes):
        data = dict(date='2024-02-29', amount_cents=101, description='Factura', notes='',
                    category_id=self.tax['categories'][0]['id'], account_id=self.tax['accounts'][0]['id'], type='', tags=[])
        data.update(changes)
        return data

    def create(self, **changes):
        status, item, _ = self.request('/api/expenses', 'POST', self.payload(**changes))
        self.assertEqual(status, 201, item)
        return item

    def filtered(self, endpoint='expenses', **filters):
        query = dict(from_='2024-02-01', to='2024-03-02')
        query.update(filters)
        query['from'] = query.pop('from_')
        status, data, _ = self.request('/api/' + endpoint + '?' + urllib.parse.urlencode(query))
        self.assertEqual(status, 200, data)
        return data

    def test_authorization_shell_assets_api_and_third_user(self):
        for path in ('/', '/app.js', '/fonts/space-grotesk-400.woff2', '/api/me', '/api/expenses', '/unknown'):
            # HTTP optional surrounding whitespace is normalized by the parser.
            for identity in (None, 'third@example.com', USER.upper(), USER + '.invalid'):
                self.assertEqual(self.request(path, user=identity)[0], 403, (path, identity))
        self.assertEqual(self.request('/health', user=None)[1], {'ok': True})
        self.assertEqual(self.request('/api/me')[1]['name'], 'Laia')
        self.assertEqual(self.request('/api/me', user='second@example.com')[0], 200)
        status, _, headers = self.request('/')
        self.assertEqual(status, 200)
        self.assertEqual(headers['Cache-Control'], 'no-store')
        self.assertIn("default-src 'none'", headers['Content-Security-Policy'])
        self.assertNotIn('Access-Control-Allow-Origin', headers)
        conn = http.client.HTTPConnection('127.0.0.1', self.port)
        conn.putrequest('GET', '/api/me')
        conn.putheader('Tailscale-User-Login', USER)
        conn.putheader('Tailscale-User-Login', 'second@example.com')
        conn.endheaders()
        self.assertEqual(conn.getresponse().status, 403)
        conn.close()

    def test_mutation_origin_header_json_and_body_limit(self):
        for headers, expected in [({'Origin': None}, 403), ({'Origin': ORIGIN + '/'}, 403),
                                  ({'Origin': 'https://evil.test'}, 403), ({'X-Exppenses-Request': None}, 403),
                                  ({'Content-Type': 'text/plain'}, 415)]:
            self.assertEqual(self.request('/api/expenses', 'POST', self.payload(), headers=headers)[0], expected)
        self.assertEqual(self.request('/api/expenses', 'POST', raw='{')[0], 400)
        self.assertEqual(self.request('/api/expenses', 'POST', raw='[' * 40 + ']' * 40)[0], 400)
        self.assertEqual(self.request('/api/expenses', 'POST', raw=' ' * 33000)[0], 413)
        self.assertEqual(self.filtered()['count'], 0)

    def test_cents_real_dates_and_optional_type(self):
        for amount in (0, -1, 1.01, 1.0, '101', True, 10000000001, 2**64):
            self.assertEqual(self.request('/api/expenses', 'POST', self.payload(amount_cents=amount))[0], 422, amount)
        for date in ('2023-02-29', '2024-02-30', '1900-02-29', '2024-04-31', '2024-13-01', '2024-2-01', '2024-01-01Z'):
            self.assertEqual(self.request('/api/expenses', 'POST', self.payload(date=date))[0], 422, date)
        first = self.create(amount_cents=101, type='fixed')
        self.create(amount_cents=202, type='variable')
        self.assertEqual(first['amount_cents'], 101)
        self.assertEqual(self.filtered()['total_cents'], 303)
        self.assertEqual(self.filtered(type='fixed')['count'], 1)

    def test_tags_aggregation_zero_fill_and_shared_filters(self):
        tags = []
        for name in ('Casa', 'Energia'):
            status, tag, _ = self.request('/api/taxonomy/tags', 'POST', {'name': name})
            self.assertEqual(status, 201)
            tags.append(tag['id'])
        category = self.tax['categories'][0]['id']
        self.create(tags=tags, description='Llum especial', amount_cents=101, type='fixed')
        self.create(tags=tags[:1], amount_cents=202)
        self.create(amount_cents=500)
        filters = dict(tag=tags[0], compare=','.join(str(c['id']) for c in self.tax['categories'][:3]))
        listed = self.filtered(**filters)
        analytics = self.filtered('analytics', **filters)
        self.assertEqual((listed['count'], listed['total_cents']), (2, 303))
        self.assertEqual((analytics['count'], analytics['total_cents'], analytics['average_cents']), (2, 303, 152))
        self.assertEqual(len(analytics['daily']), 31)
        self.assertEqual(len(analytics['monthly']), 2)
        self.assertEqual(analytics['monthly'][1]['total_cents'], 0)
        self.assertEqual(sum(c['total_cents'] for c in analytics['categories']), 303)
        self.assertEqual(sum(c['total_cents'] for c in analytics['comparison']), 303)
        for c in analytics['comparison']:
            self.assertEqual(len(c['monthly']), 2)
        narrowed = dict(filters, q='especial', category=category, account=self.tax['accounts'][0]['id'], type='fixed')
        self.assertEqual(self.filtered(**narrowed)['total_cents'], 101)
        self.assertEqual(self.filtered('analytics', **narrowed)['total_cents'], 101)
        exported = list(csv.reader(io.StringIO(self.filtered('export.csv', **narrowed))))
        self.assertEqual(len(exported), 2)
        self.assertEqual(exported[1][2], '101')
        page = self.filtered(limit=1, page=2, sort='amount', direction='desc')
        self.assertEqual(page['count'], 3)
        self.assertEqual(page['items'][0]['amount_cents'], 202)

    def test_stale_updates_deletes_and_atomic_tag_validation(self):
        item = self.create()
        update = self.payload(version=item['version'], amount_cents=222)
        status, changed, _ = self.request(f"/api/expenses/{item['id']}", 'PUT', update, user='second@example.com')
        self.assertEqual(status, 200)
        self.assertEqual(changed['updated_by'], 'second@example.com')
        self.assertEqual(self.request(f"/api/expenses/{item['id']}", 'PUT', update)[0], 409)
        self.assertEqual(self.request(f"/api/expenses/{item['id']}", 'DELETE', {'version': 1})[0], 409)
        invalid = self.payload(version=2, amount_cents=999, tags=[999999])
        self.assertEqual(self.request(f"/api/expenses/{item['id']}", 'PUT', invalid)[0], 422)
        self.assertEqual(self.filtered()['items'][0]['amount_cents'], 222)
        self.assertEqual(self.request(f"/api/expenses/{item['id']}", 'DELETE', {'version': 2})[0], 200)
        self.assertGreater(self.create()['id'], item['id'])

    def test_concurrent_writers_have_one_winner(self):
        item = self.create()
        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
            responses = list(pool.map(lambda cents: self.request(f"/api/expenses/{item['id']}", 'PUT', self.payload(version=1, amount_cents=cents))[0], (111, 222)))
        self.assertEqual(sorted(responses), [200, 409])

    def test_archive_referenced_taxonomy_reactivate_and_retain(self):
        item = self.create()
        for kind, field in (('categories', 'category_id'), ('accounts', 'account_id')):
            selected = next(t for t in self.tax[kind] if t['id'] == item[field])
            status, result, _ = self.request(f"/api/taxonomy/{kind}/{selected['id']}", 'DELETE', {'version': selected['version']})
            self.assertEqual(status, 200)
            self.assertTrue(result['archived'])
        self.assertEqual(self.request('/api/expenses', 'POST', self.payload())[0], 422)
        self.assertEqual(self.request(f"/api/expenses/{item['id']}", 'PUT', self.payload(version=1, description='Historial conservat'))[0], 200)
        for kind, field in (('categories', 'category_id'), ('accounts', 'account_id')):
            selected = next(t for t in self.tax[kind] if t['id'] == item[field])
            self.assertEqual(self.request(f"/api/taxonomy/{kind}/{selected['id']}", 'PUT', dict(name=selected['name'], archived=False, version=2))[0], 200)
        self.create()

    def test_csv_formula_injection_literal_search_and_allowlisted_sort(self):
        self.create(description='  =SUM(A1:A2)', notes='@command', amount_cents=123)
        self.create(description='100%_literal', amount_cents=100)
        rows = list(csv.reader(io.StringIO(self.filtered('export.csv', q='=SUM'))))
        self.assertTrue(rows[1][1].startswith("'"))
        self.assertTrue(rows[1][7].startswith("'"))
        self.assertEqual(self.filtered(q='%_')['count'], 1)
        for query in ('sort=amount%3BDROP+TABLE+expenses', 'page=0', 'from=2024-02-30', 'q=a&q=b', 'unknown=x', 'from=1900-01-01&to=2100-01-01'):
            self.assertEqual(self.request('/api/expenses?' + query)[0], 422, query)

    def test_startup_fails_closed(self):
        for users in ('', 'a,b,c', 'a,a', 'a,'):
            env = dict(self.env, EXPPENSES_USERS=users)
            result = subprocess.run([BINARY], env=env, capture_output=True, timeout=5)
            self.assertNotEqual(result.returncode, 0)
        for change in ({'EXPPENSES_BIND': '0.0.0.0'}, {'EXPPENSES_ORIGIN': ''}, {'EXPPENSES_CURRENCY': 'JPY'}):
            result = subprocess.run([BINARY], env=dict(self.env, **change), capture_output=True, timeout=5)
            self.assertNotEqual(result.returncode, 0)

    def test_restart_preserves_ledger_and_currency(self):
        item = self.create(description='Conservada després de reiniciar')
        self.stop()
        mismatch = subprocess.run([BINARY], env=dict(self.env, EXPPENSES_CURRENCY='USD'),
                                  capture_output=True, timeout=5)
        self.assertNotEqual(mismatch.returncode, 0)
        self.process = subprocess.Popen([BINARY], env=self.env, stdout=self.log, stderr=self.log)
        for _ in range(100):
            self.assertIsNone(self.process.poll(), 'Server failed to restart')
            try:
                if self.request('/health', user=None)[0] == 200:
                    break
            except (ConnectionError, OSError):
                time.sleep(.05)
        else:
            self.fail('Server did not restart')
        saved = self.filtered()['items']
        self.assertEqual(len(saved), 1)
        self.assertEqual((saved[0]['id'], saved[0]['amount_cents'], saved[0]['version']),
                         (item['id'], 101, 1))

    def test_incomes_kinds_balance_and_csv(self):
        income_cat = next(c for c in self.tax['categories'] if c['kind'] == 'income')
        self.assertEqual(self.tax['categories'][0]['kind'], 'expense')
        spent = self.create(amount_cents=500)
        self.assertEqual(spent['kind'], 'expense')
        earned = self.create(kind='income', category_id=income_cat['id'], amount_cents=2000, description='Sou')
        self.assertEqual(earned['kind'], 'income')
        for bad in (self.payload(kind='income'), self.payload(category_id=income_cat['id']), self.payload(kind='gift')):
            self.assertEqual(self.request('/api/expenses', 'POST', bad)[0], 422, bad)
        analytics = self.filtered('analytics')
        self.assertEqual((analytics['count'], analytics['total_cents'], analytics['income']['count'],
                          analytics['income']['total_cents'], analytics['balance_cents']), (1, 500, 1, 2000, 1500))
        self.assertEqual(sum(c['total_cents'] for c in analytics['income']['categories']), 2000)
        self.assertEqual(sum(p['total_cents'] for p in analytics['income']['daily']), 2000)
        listed = self.filtered()
        self.assertEqual((listed['count'], listed['total_cents'], listed['income_total_cents']), (2, 500, 2000))
        self.assertEqual(self.filtered(kind='income')['count'], 1)
        self.assertEqual(self.filtered('analytics', kind='expense')['income']['total_cents'], 0)
        self.assertEqual(self.request('/api/expenses?kind=gift')[0], 422)
        # An edit without "kind" keeps the movement's kind.
        status, edited, _ = self.request(f"/api/expenses/{earned['id']}", 'PUT',
                                         self.payload(category_id=income_cat['id'], amount_cents=2100, version=earned['version']))
        self.assertEqual((status, edited['kind'], edited['amount_cents']), (200, 'income', 2100))
        rows = list(csv.reader(io.StringIO(self.filtered('export.csv', sort='amount'))))
        self.assertEqual(rows[0][8], 'Moviment')
        self.assertEqual(sorted(r[8] for r in rows[1:]), ['despesa', 'ingrés'])
        status, created, _ = self.request('/api/taxonomy/categories', 'POST', {'name': 'Lloguer cobrat', 'kind': 'income'})
        self.assertEqual((status, created['kind']), (201, 'income'))
        self.assertEqual(self.request(f"/api/taxonomy/categories/{created['id']}", 'PUT',
                                      {'name': 'Lloguer cobrat', 'kind': 'expense', 'version': created['version']})[0], 422)
        self.assertEqual(self.request('/api/taxonomy/accounts', 'POST', {'name': 'Banc', 'kind': 'income'})[0], 422)

    def test_description_is_optional(self):
        item = self.create(description='')
        self.assertEqual(item['description'], '')
        payload = self.payload(); payload.pop('description')
        status, created, _ = self.request('/api/expenses', 'POST', payload)
        self.assertEqual((status, created['description']), (201, ''))
        self.assertEqual(self.request('/api/expenses', 'POST', self.payload(description='x' * 241))[0], 422)
        self.assertEqual(self.filtered()['count'], 2)

    def test_excluded_tag_hides_tagged_movements(self):
        tag = self.request('/api/taxonomy/tags', 'POST', {'name': 'Vacances'})[1]
        other = self.request('/api/taxonomy/tags', 'POST', {'name': 'Nens'})[1]
        self.create(amount_cents=100, tags=[tag['id']])
        self.create(amount_cents=200, tags=[tag['id'], other['id']])
        self.create(amount_cents=400, tags=[other['id']])
        self.create(amount_cents=800)
        listed = self.filtered(not_tag=tag['id'])
        self.assertEqual((listed['count'], listed['total_cents']), (2, 1200))
        self.assertEqual(self.filtered('analytics', not_tag=tag['id'])['total_cents'], 1200)
        self.assertEqual(self.filtered(tag=other['id'], not_tag=tag['id'])['total_cents'], 400)
        self.assertEqual(self.request('/api/expenses?not_tag=abc')[0], 422)

    def test_transfers_two_sides_excluded_from_totals(self):
        acc = [a['id'] for a in self.tax['accounts']]
        self.assertFalse(any(c.get('system') for c in self.tax['categories'] if c['name'] not in ('Transferència enviada', 'Transferència rebuda')))
        system = {c['name']: c for c in self.tax['categories'] if c.get('system') == 'transfer'}
        self.assertEqual(set(system), {'Transferència enviada', 'Transferència rebuda'})
        self.create(amount_cents=1000)
        body = {'date': '2024-02-10', 'amount_cents': 25000, 'from_account_id': acc[0], 'to_account_id': acc[1], 'description': 'Estalvi'}
        status, t, _ = self.request('/api/transfers', 'POST', body)
        self.assertEqual((status, t['from_account_id'], t['to_account_id']), (201, acc[0], acc[1]), t)
        self.assertEqual(self.request('/api/transfers', 'POST', dict(body, to_account_id=acc[0]))[0], 422)
        # Listed once without account filter; per account, each side with its sign.
        listed = self.filtered()
        self.assertEqual((listed['count'], listed['total_cents'], listed['income_total_cents']), (2, 1000, 0))
        row = next(r for r in listed['items'] if r['transfer_id'])
        self.assertEqual((row['kind'], row['transfer_account']), ('expense', 'Efectiu'))
        second = self.filtered(account=acc[1])
        self.assertEqual([(r['kind'], r['amount_cents']) for r in second['items']], [('income', 25000)])
        self.assertEqual(self.filtered(kind='transfer')['count'], 1)
        self.assertEqual(self.filtered(kind='expense')['count'], 1)
        analytics = self.filtered('analytics')
        self.assertEqual((analytics['total_cents'], analytics['income']['total_cents']), (1000, 0))
        # Its movements cannot be edited or deleted as plain expenses; system categories are protected.
        self.assertEqual(self.request(f"/api/expenses/{row['id']}", 'PUT', self.payload(version=row['version']))[0], 422)
        self.assertEqual(self.request(f"/api/expenses/{row['id']}", 'DELETE', {'version': row['version']})[0], 422)
        self.assertEqual(self.request('/api/expenses', 'POST', self.payload(category_id=system['Transferència enviada']['id']))[0], 422)
        cat = system['Transferència enviada']
        self.assertEqual(self.request(f"/api/taxonomy/categories/{cat['id']}", 'PUT', {'name': 'X', 'version': cat['version']})[0], 422)
        self.assertEqual(self.request(f"/api/taxonomy/categories/{cat['id']}", 'DELETE', {'version': cat['version']})[0], 422)
        rows = list(csv.reader(io.StringIO(self.request('/api/export.csv?from=2024-02-01&to=2024-03-02')[1])))
        self.assertEqual(rows[0][11], 'Transferència')
        self.assertIn(['transferència', 'Compte compartit → Efectiu'], [[r[8], r[11]] for r in rows[1:]])
        # Edit moves both sides; stale versions conflict; delete removes both.
        status, edited, _ = self.request(f"/api/transfers/{t['id']}", 'PUT', dict(body, amount_cents=30000, from_account_id=acc[1], to_account_id=acc[0], version=t['version']))
        self.assertEqual((status, edited['from_account_id'], edited['amount_cents']), (200, acc[1], 30000))
        self.assertEqual([r['kind'] for r in self.filtered(account=acc[0])['items'] if r['transfer_id']], ['income'])
        self.assertEqual(self.request(f"/api/transfers/{t['id']}", 'DELETE', {'version': t['version']})[0], 409)
        self.assertEqual(self.request(f"/api/transfers/{t['id']}", 'DELETE', {'version': edited['version']})[0], 200)
        self.assertEqual(self.filtered()['count'], 1)
        self.assertEqual(self.filtered(account=acc[1])['count'], 0)

    def test_vehicles_expenses_filters_analytics_csv_and_odometer(self):
        status, focus, _ = self.request('/api/taxonomy/vehicles', 'POST', {'name': 'Ford Focus'})
        self.assertEqual(status, 201, focus)
        ka = self.request('/api/taxonomy/vehicles', 'POST', {'name': 'Ford Ka'})[1]
        a = self.create(amount_cents=5000, vehicle_id=focus['id'])
        self.assertEqual(a['vehicle_id'], focus['id'])
        self.create(amount_cents=3000, vehicle_id=ka['id'])
        self.create(amount_cents=700)
        self.assertEqual(self.request('/api/expenses', 'POST', self.payload(vehicle_id=999))[0], 422)
        income = next(c for c in self.tax['categories'] if c['kind'] == 'income')
        self.assertEqual(self.request('/api/expenses', 'POST', self.payload(kind='income', category_id=income['id'], vehicle_id=ka['id']))[0], 422)
        # Absent vehicle_id keeps it on edit; null removes it.
        edit = {k: v for k, v in self.payload(amount_cents=5100, version=a['version']).items()}
        status, edited, _ = self.request(f"/api/expenses/{a['id']}", 'PUT', edit)
        self.assertEqual((status, edited['vehicle_id']), (200, focus['id']))
        listed = self.filtered(vehicle=focus['id'])
        self.assertEqual((listed['count'], listed['items'][0]['vehicle']), (1, 'Ford Focus'))
        analytics = self.filtered('analytics')
        self.assertEqual({v['name']: v['total_cents'] for v in analytics['vehicles']}, {'Ford Focus': 5100, 'Ford Ka': 3000})
        rows = list(csv.reader(io.StringIO(self.request('/api/export.csv?from=2024-02-01&to=2024-03-02')[1])))
        self.assertEqual(rows[0][10], 'Vehicle')
        self.assertEqual(sorted(r[10] for r in rows[1:]), ['', 'Ford Focus', 'Ford Ka'])
        # Odometer: one reading per vehicle and year; null deletes.
        self.assertEqual(self.request(f"/api/vehicles/{focus['id']}/odometer/2024", 'PUT', {'km': 100000})[0], 200)
        self.assertEqual(self.request(f"/api/vehicles/{focus['id']}/odometer/2025", 'PUT', {'km': 112500})[0], 200)
        self.assertEqual(self.request(f"/api/vehicles/{focus['id']}/odometer/2025", 'PUT', {'km': 112000})[0], 200)
        self.assertEqual(self.request(f"/api/vehicles/{focus['id']}/odometer/2025", 'PUT', {'km': -1})[0], 422)
        self.assertEqual(self.request(f"/api/vehicles/{focus['id']}/odometer/2025", 'PUT', {'km': 1.5})[0], 422)
        self.assertEqual(self.request("/api/vehicles/999/odometer/2025", 'PUT', {'km': 1})[0], 404)
        self.assertEqual(self.request(f"/api/vehicles/{ka['id']}/odometer/2025", 'PUT', {'km': 1}, headers={'Origin': None})[0], 403)
        tax = self.request('/api/taxonomy')[1]
        cars = {v['name']: v for v in tax['vehicles']}
        self.assertEqual(cars['Ford Focus']['odometer'], {'2024': 100000, '2025': 112000})
        self.assertEqual(cars['Ford Ka']['odometer'], {})
        self.assertEqual(self.request(f"/api/vehicles/{focus['id']}/odometer/2024", 'PUT', {'km': None})[0], 200)
        self.assertEqual(self.request('/api/taxonomy')[1]['vehicles'][0]['odometer'], {'2025': 112000})
        # A used vehicle is archived, an unused one deleted (with its readings).
        status, result, _ = self.request(f"/api/taxonomy/vehicles/{focus['id']}", 'DELETE', {'version': focus['version']})
        self.assertEqual((status, result['archived']), (200, True))
        unused = self.request('/api/taxonomy/vehicles', 'POST', {'name': 'Moto'})[1]
        self.request(f"/api/vehicles/{unused['id']}/odometer/2025", 'PUT', {'km': 5})
        status, result, _ = self.request(f"/api/taxonomy/vehicles/{unused['id']}", 'DELETE', {'version': unused['version']})
        self.assertEqual((status, result['deleted']), (200, True))
        # Archived vehicles cannot be assigned to new movements.
        self.assertEqual(self.request('/api/expenses', 'POST', self.payload(vehicle_id=focus['id']))[0], 422)

    def test_category_groups_filters_analytics_and_kind_rules(self):
        status, casa, _ = self.request('/api/taxonomy/groups', 'POST', {'name': 'Casa'})
        self.assertEqual((status, casa['kind']), (201, 'expense'))
        cats = {c['name']: c for c in self.tax['categories']}
        status, llum, _ = self.request(f"/api/taxonomy/categories/{cats['Llum']['id']}", 'PUT',
                                       {'name': 'Llum', 'archived': False, 'version': cats['Llum']['version'], 'group_id': casa['id']})
        self.assertEqual((status, llum['group_id']), (200, casa['id']))
        status, telefon, _ = self.request('/api/taxonomy/categories', 'POST', {'name': 'Telèfon/Internet', 'group_id': casa['id']})
        self.assertEqual((status, telefon['group_id']), (201, casa['id']))
        income_cat = next(c for c in self.tax['categories'] if c['kind'] == 'income')
        self.assertEqual(self.request(f"/api/taxonomy/categories/{income_cat['id']}", 'PUT',
                                      {'name': income_cat['name'], 'version': income_cat['version'], 'group_id': casa['id']})[0], 422)
        self.assertEqual(self.request('/api/taxonomy/accounts', 'POST', {'name': 'X', 'group_id': casa['id']})[0], 422)
        self.create(category_id=llum['id'], amount_cents=300)
        self.create(category_id=telefon['id'], amount_cents=200)
        self.create(category_id=cats['Oci']['id'], amount_cents=100)
        self.assertEqual(self.filtered(group=casa['id'])['total_cents'], 500)
        analytics = self.filtered('analytics')
        grouped = {c['name']: c['group_id'] for c in analytics['categories']}
        self.assertEqual((grouped['Llum'], grouped['Telèfon/Internet'], grouped['Oci']), (casa['id'], casa['id'], None))
        rows = list(csv.reader(io.StringIO(self.filtered('export.csv', sort='amount', direction='desc'))))
        self.assertEqual((rows[0][9], rows[1][9], rows[3][9]), ('Grup', 'Casa', ''))
        tax = self.request('/api/taxonomy')[1]
        self.assertEqual([g['name'] for g in tax['groups']], ['Casa'])
        # An edit without group_id keeps the group; deleting the group only ungroups.
        current = next(c for c in tax['categories'] if c['id'] == llum['id'])
        status, renamed, _ = self.request(f"/api/taxonomy/categories/{llum['id']}", 'PUT', {'name': 'Electricitat', 'version': current['version']})
        self.assertEqual((status, renamed['group_id']), (200, casa['id']))
        self.assertEqual(self.request(f"/api/taxonomy/groups/{casa['id']}", 'DELETE', {'version': casa['version']})[1], {'archived': False, 'deleted': True})
        tax = self.request('/api/taxonomy')[1]
        self.assertEqual(tax['groups'], [])
        self.assertTrue(all(c['group_id'] is None for c in tax['categories']))
        self.assertEqual(self.filtered('analytics')['total_cents'], 600)

    def test_empty_analytics_and_archived_tag_retention(self):
        empty = self.filtered('analytics')
        self.assertEqual((empty['count'], empty['total_cents'], empty['average_cents']), (0, 0, 0))
        self.assertEqual(len(empty['daily']), 31)
        self.assertTrue(all(p['total_cents'] == 0 for p in empty['daily'] + empty['monthly']))
        status, tag, _ = self.request('/api/taxonomy/tags', 'POST', {'name': 'Històrica'})
        self.assertEqual(status, 201)
        item = self.create(tags=[tag['id']])
        status, archived, _ = self.request(f"/api/taxonomy/tags/{tag['id']}", 'DELETE', {'version': 1})
        self.assertEqual(status, 200)
        self.assertTrue(archived['archived'])
        self.assertEqual(self.request('/api/expenses', 'POST', self.payload(tags=[tag['id']]))[0], 422)
        self.assertEqual(self.request(f"/api/expenses/{item['id']}", 'PUT',
                                      self.payload(tags=[tag['id']], version=1))[0], 200)
        self.assertEqual(self.filtered(tag=tag['id'])['count'], 1)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--binary', required=True, type=lambda p: str(pathlib.Path(p).resolve()))
    args = parser.parse_args()
    BINARY = args.binary
    if not os.path.isfile(BINARY) or not os.access(BINARY, os.X_OK):
        parser.error('An existing executable is required. This suite never builds it.')
    unittest.main(argv=['integration.py'], verbosity=2)
