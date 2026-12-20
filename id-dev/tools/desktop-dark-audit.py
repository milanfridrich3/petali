#!/usr/bin/env python3
"""Not deployed. Same rendered-contrast audit as dark-audit.py, for the DESKTOP app's Petali ID panel (Account + Devices tabs) in the real renderer
with a stubbed petaliAPI. usage: python3 desktop-dark-audit.py APP_DIR OUTDIR [day|night ...]"""
import io, json, os, sys, importlib.util
APP = sys.argv[1]; OUT = sys.argv[2]; THEMES = sys.argv[3:] or ['day', 'night']; os.makedirs(OUT, exist_ok=True)
spec = importlib.util.spec_from_file_location('da', os.path.join(os.path.dirname(__file__), 'dark-audit.py'))
src = open(spec.origin).read().split("def run():")[0]            # reuse COLLECT / HIDE / measure() without running the web audit
src = src.replace("BASE = sys.argv[1].rstrip('/'); OUT = sys.argv[2]; THEMES = sys.argv[3:] or ['day', 'night']", "").replace("import os; os.makedirs(OUT, exist_ok=True)", "")
ns = {}; exec(src, ns)
ns['COLLECT'] = ns['COLLECT'].replace("document.querySelectorAll('body *')", "document.querySelectorAll('#accountModal *')")
from playwright.sync_api import sync_playwright

ME = '11111111-1111-4111-8111-111111111111'; OTHER = '22222222-2222-4222-8222-222222222222'
USER = {'petaliId': 'PTL-AAAA-BBBB-CCCC', 'email': 'a@example.com', 'emailVerified': False, 'displayName': 'Ana', 'createdAt': '2026-11-01T10:00:00.000Z', 'updatedAt': '2026-11-01T10:00:00.000Z', 'passwordChangedAt': '2026-11-01T10:00:00.000Z', 'deletionRequestedAt': None, 'hasPassword': True, 'authProvider': 'password'}
dv = lambda i, n, **o: {'id': i, 'name': n, 'platform': 'win32', 'appVersion': '1.6.0', 'status': 'active', 'removed': False, 'historyDeleted': False, 'hardware': {'cpu': 'Ryzen 7', 'ramGb': 32, 'threads': 16, 'os': '10.0.22631', 'arch': 'x64'}, 'lastSyncAt': '2026-11-07T08:00:00.000Z', 'createdAt': '2026-09-01T08:00:00.000Z', 'isLocal': i == ME, **o}
OV = {'signedIn': True, 'online': True, 'local': {'id': ME, 'name': 'DESK', 'platform': 'win32', 'hardware': {'cpu': 'Ryzen 7', 'ramGb': 32}, 'registered': True}, 'devices': [dv(ME, 'DESK'), dv(OTHER, 'LAPTOP', status='offline'), dv('33333333-3333-4333-8333-333333333333', 'OLD PC', removed=True, status='removed')], 'source': 'cloud', 'cachedAt': '2026-11-07T08:00:00.000Z', 'selectedId': None, 'pending': [], 'lastOpError': None, 'syncStatus': 'idle'}
SUM = {'range': {'days': 30}, 'usage': {'activeMs': 5400000, 'activeDays': 2, 'daily': [{'day': '2026-11-01', 'activeMs': 1800000, 'sessions': 1}, {'day': '2026-11-06', 'activeMs': 3600000, 'sessions': 2}]}, 'apps': {'attributedMs': 6200, 'unknownMs': 200, 'top': [{'app': 'chrome.exe', 'ms': 5000}], 'otherMs': 0}, 'health': {'episodes': 3, 'months': [], 'topProblems': []}, 'performance': {'months': ['2026-11']}, 'coverage': {'firstDay': '2026-09-01', 'lastDay': '2026-11-06', 'usageDays': 3}}
SESS = {'ok': True, 'sessions': [{'id': 's1', 'current': True, 'deviceName': 'Petali desktop', 'lastUsedAt': '2026-11-07T08:00:00.000Z', 'createdAt': '2026-11-01T08:00:00.000Z'}, {'id': 's2', 'current': False, 'deviceName': 'Petali Web', 'lastUsedAt': '2026-11-06T08:00:00.000Z', 'createdAt': '2026-11-01T08:00:00.000Z'}]}
STUB = """(() => { const D = %s; const st = { status: 'signed-in', persisted: true, offline: false, user: D.USER };
  const base = { getAppInfo: () => Promise.resolve({ name: 'Petali', version: '1.6.0', edition: 'full', limitedMonitoring: false }),
    account: { refreshProfile: () => Promise.resolve({ ok: true, state: st }), getState: () => Promise.resolve(st), onState: (cb) => {}, listSessions: () => Promise.resolve(D.SESS), securityEvents: () => Promise.resolve({ ok: true, events: [] }), listSecurityEvents: () => Promise.resolve({ ok: true, events: [{ id: 'e1', type: 'login', createdAt: '2026-11-07T08:00:00.000Z', client: 'Petali desktop' }] }), getSettings: () => Promise.resolve({ ok: true, settings: { securityAlerts: true } }), openExternal: () => {} },
    devices: { getOverview: () => Promise.resolve(D.OV), refresh: () => Promise.resolve(D.OV), summary: () => Promise.resolve({ ok: true, source: 'cloud', fetchedAt: '2026-11-07T09:00:00.000Z', summary: D.SUM }), select: () => Promise.resolve(D.OV) },
    sync: { getState: () => Promise.resolve({ status: 'idle', lastSyncAt: '2026-11-07T08:00:00.000Z', enabled: true }), onState: (cb) => {} },
    family: { getState: () => Promise.resolve({ ok: true, family: null, me: null, members: [], received: [] }), onState: (cb) => {} } };
  const api = new Proxy(base, { get: (t, k) => { if (k in t) return t[k]; if (k === 'onMetrics') return (cb) => { window.__metricsCb = cb; }; return () => Promise.resolve(null); } }); window.petaliAPI = api; })();""" % json.dumps({'USER': USER, 'OV': OV, 'SUM': SUM, 'SESS': SESS})

res = {}
with sync_playwright() as p:
    b = p.chromium.launch()
    for theme in THEMES:
        ctx = b.new_context(viewport={'width': 1100, 'height': 3400}, color_scheme='dark' if theme == 'night' else 'light')
        page = ctx.new_page(); errs = []
        page.on('pageerror', lambda e: errs.append(str(e)))
        page.add_init_script(STUB)
        page.clock.set_fixed_time('2026-12-03T23:00:00' if theme == 'night' else '2026-12-03T12:00:00')
        page.goto('file://' + os.path.join(APP, 'renderer', 'index.html')); page.wait_for_timeout(800)
        # the app resolves day/night from its own schedule (PetaliThemeSchedule); the pinned clock makes that deterministic
        page.wait_for_timeout(400); assert page.evaluate("() => document.getElementById('app').classList.contains('night')") == (theme == 'night'), 'theme did not resolve as expected'
        page.evaluate("() => { const o = document.getElementById('onboarding'); if (o) o.remove(); }")
        bad_all = []; n_all = 0
        def snap(name, wait=500):
            global bad_all, n_all
            page.wait_for_timeout(wait); page.screenshot(path=f'{OUT}/{theme}-{name}.png')
            bad, n = ns['measure'](page, name); bad_all += bad; n_all += n
        opener = page.query_selector('#accountButton')
        if opener: opener.click(); page.wait_for_timeout(900)
        else: errs.append('no account opener found')
        # audit-only: un-clip the scrolling modal so every element is painted where it is measured (nothing below the fold)
        page.add_style_tag(content='.modal{max-height:none!important;overflow:visible!important}.modal-body{max-height:none!important;overflow:visible!important}'); page.wait_for_timeout(700)
        snap('account', 900)
        for det in page.query_selector_all('#accountModal details'): det.evaluate('e => e.open = true')
        snap('account-expanded', 250)
        for tab, nm in (('#accountTabDevices', 'devices'), ('#accountTabFamily', 'family')):
            t = page.query_selector(tab)
            if t and t.is_visible(): t.click(); snap(nm, 700)
        # live theme switching (no restart): flip the same three classes the app's render() flips, with the Account tab open, and measure again
        page.click('#accountTabAccount'); page.wait_for_timeout(300)
        for to in (('night', 'day') if theme == 'day' else ('day', 'night')):
            page.evaluate("(night) => { for (const el of [document.getElementById('app'), document.body, document.documentElement]) el.classList.toggle('night', night); }", to == 'night')
            snap('live-to-' + to, 1800)
        res[theme] = {'checked': n_all, 'failures': bad_all, 'errors': errs[:6]}
        ctx.close()
    b.close()
json.dump(res, open(f'{OUT}/audit.json', 'w'), indent=1)
for k, v in res.items(): print(f"{k}: {v['checked']} text nodes, {len(v['failures'])} below threshold ({sum(1 for f in v['failures'] if f['page'].startswith('live'))} after live theme switches), errors: {v['errors']}")
