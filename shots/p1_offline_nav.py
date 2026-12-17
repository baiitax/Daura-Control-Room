"""P1-5 gate — offline navigation robustness (RSC flight cache).

Scenario
--------
Today (pre-fix) an offline client-side navigation fails its `?_rsc=` flight
fetch and Next.js falls back to a FULL document navigation, which only works
while every route happens to be in the precache and which discards all client
state (form inputs, scroll, router memory). This gate proves the `daura-rsc`
NetworkFirst cache (app/sw.ts) makes client navigation survive a dead network
as a true SPA navigation:

  online   login → push /result (warms /result flight) → reload → back home
           (forces + warms the /?_rsc flight) → assert cache warmed
  dead     server killed AND context offline (belt + braces: the page target
           and the SW's own fetches must both fail)
           reload home (P0 document precache) → marker set
           push /result      → flight from SW cache, NO document request,
                               window.__spa marker survives (no reload)
           goto /login       → P0 document precache still works
           reload            → document re-served by SW (session stashed and
                               restored so the login form is observable)
           go_back           → cross-document traversal offline → /result via
                               the SW document fallback (P0 contract)
           back button home  → SPA (router memory or flight cache)
  online   server back → /mine answers 200 → zero page errors

Run:  PLAYWRIGHT_BROWSERS_PATH=0 python3 shots/p1_offline_nav.py
"""
import os
import re
import signal
import subprocess
import time
from urllib.parse import urlparse

from playwright.sync_api import sync_playwright

BASE = 'http://127.0.0.1:3100'
results = []
pageerrors = []
events = []          # {'phase','kind','url','status','from_sw'}
phase = {'name': 'online'}


def check(name, ok, detail=''):
    results.append((name, ok))
    print(('PASS ' if ok else 'FAIL ') + name + ('' if ok or not detail else f' — {detail}'))


def sh(cmd):
    return subprocess.run(cmd, shell=True, capture_output=True, text=True).stdout


def pids_on(port):
    return sh(
        f"ss -tlnp 2>/dev/null | grep ':{port}' | grep -oE 'pid=[0-9]+' "
        "| cut -d= -f2 | sort -u"
    ).split()


def stop_pwa():
    try:
        os.kill(int(open('/tmp/pwa.pid').read().strip()), signal.SIGKILL)
    except Exception:
        pass
    for p in pids_on(3100):
        try:
            os.kill(int(p), signal.SIGKILL)
        except Exception:
            pass
    time.sleep(0.5)


def start_pwa():
    env = {**os.environ, 'FIELD_API_URL': 'http://127.0.0.1:4001'}
    subprocess.Popen(
        'exec node node_modules/next/dist/bin/next start -p 3100 -H 0.0.0.0',
        shell=True, cwd='/home/user/apps/field-pwa', env=env,
        stdout=open('/tmp/pwa.log', 'a'), stderr=subprocess.STDOUT,
        start_new_session=True,
    )
    for _ in range(60):
        time.sleep(1)
        ps = pids_on(3100)
        if ps:
            open('/tmp/pwa.pid', 'w').write(ps[0])
            return
    raise RuntimeError('field-pwa did not come back up')


def first_chunk_ok():
    html = sh('curl -s -m5 http://127.0.0.1:3100/login')
    m = re.search(r'/_next/static/chunks/[a-z0-9]+-[a-f0-9]+\.js', html)
    if not m:
        return False
    code = sh(
        f"curl -s -m5 -o /dev/null -w '%{{http_code}}' 'http://127.0.0.1:3100{m.group(0)}'"
    ).strip()
    return code == '200'


def login(page):
    page.goto(f'{BASE}/login', wait_until='networkidle')
    page.wait_for_timeout(600)
    page.evaluate("localStorage.setItem('daura.fp','sha256-android-9f8e7d6c5b4a')")
    for _ in range(10):
        page.locator('input[type=tel]').fill('+2348031234567')
        page.locator('input[type=password]').fill('482910')
        if page.locator('button[type=submit]').is_enabled():
            break
        page.wait_for_timeout(700)
    page.click('button[type=submit]')
    page.wait_for_url(f'{BASE}/', timeout=15000)
    page.wait_for_selector('text=Submit Result', timeout=15000)


def doc_path(url):
    """Path of a same-origin bare document URL ('/' or '/result'), else None."""
    path = urlparse(url).path
    return path if path in ('/', '/result') else None


def spa_nav(page, name, click, url, marker_selector, require_flight=False):
    """One offline SPA navigation with the P1-5 assertions.

    The marker is set immediately before the navigation: it survives only
    if the router stays in the SPA (a hard navigation reloads the document
    and wipes it). A navigation may legitimately need no flight fetch at
    all (router memory), so the flight assertions only apply when a fetch
    happened — and then it must come from the SW cache with a 200.
    require_flight=True for the path that MUST hit the network layer
    (target route absent from the router cache after a reload).
    """
    phase['name'] = name
    page.evaluate("window.__spa = 'alive'")
    page.click(click)
    page.wait_for_url(url, timeout=15000)
    page.wait_for_selector(marker_selector, timeout=15000)

    kept = page.evaluate('window.__spa') == 'alive'
    check(f'{name}: client state preserved (no document reload)', kept,
          'window.__spa marker was wiped — router fell back to hard navigation')

    evs = [e for e in events if e['phase'] == name]
    rsc = [e for e in evs if '_rsc=' in e['url']]
    bad = [e for e in rsc if not (e['kind'] == 'resp' and e['status'] == 200
                                  and e['from_sw'])]
    check(f'{name}: any flight fetch served by SW (else router memory)',
          not bad, f'bad flight events: {bad}')
    if require_flight:
        check(f'{name}: flight fetch actually issued and hit the SW cache',
              any(e['kind'] == 'resp' and e['status'] == 200
                  and e['from_sw'] for e in rsc),
              f'expected a flight fetch, events: {evs}')
    bare = [e for e in evs if doc_path(e['url']) and '_rsc=' not in e['url']]
    check(f'{name}: no hard-nav document request', not bare,
          f'unexpected document requests: {bare}')
    failed = [e for e in evs if '_rsc=' in e['url'] and e['kind'] == 'failed']
    check(f'{name}: flight fetch did not fail at the page layer', not failed,
          f'requestfailed: {failed}')


with sync_playwright() as p:
    # Self-heal: a previous crashed run may have left the PWA down.
    if not pids_on(3100):
        print('server down at start — restarting')
        start_pwa()
    browser = p.chromium.launch()
    ctx = browser.new_context(viewport={'width': 390, 'height': 844})
    page = ctx.new_page()
    page.on('pageerror', lambda e: pageerrors.append(str(e)[:300]))
    page.on('response', lambda r: events.append({
        'phase': phase['name'], 'kind': 'resp', 'url': r.url,
        'status': r.status, 'from_sw': r.from_service_worker,
    }))
    page.on('requestfailed', lambda r: events.append({
        'phase': phase['name'], 'kind': 'failed', 'url': r.url,
        'status': 0, 'from_sw': False,
    }))

    server_down = False
    try:
        # ---------------- online warm-up ----------------
        login(page)
        check('sw controlling', page.evaluate(
            '!!navigator.serviceWorker.controller'))

        phase['name'] = 'warm-push'
        page.click('text=Submit Result')
        page.wait_for_url(f'{BASE}/result', timeout=15000)
        page.wait_for_selector('text=Form EC8A Result', timeout=15000)

        # Reload on /result clears the in-memory router cache, so the back
        # click below MUST fetch the home flight (warms /?_rsc through the SW).
        page.reload(wait_until='networkidle')
        page.wait_for_selector('text=Form EC8A Result', timeout=15000)
        phase['name'] = 'warm-back'
        page.click('button:has-text("checklist")')
        page.wait_for_url(f'{BASE}/', timeout=15000)
        page.wait_for_selector('text=Submit Result', timeout=15000)

        rsc_cache = page.evaluate("""async () => {
          const c = await caches.open('daura-rsc');
          return (await c.keys()).map(r => r.url.replace(location.origin, ''));
        }""")
        check('daura-rsc warmed with both flights',
              any(u.startswith('/result?_rsc=') for u in rsc_cache)
              and any(u.startswith('/?_rsc=') for u in rsc_cache),
              f'cache: {rsc_cache}')

        # Reload on home: router memory empty, marker survives only SPA navs.
        page.reload(wait_until='networkidle')
        page.wait_for_selector('text=Submit Result', timeout=15000)
        page.evaluate("window.__spa = 'alive'")

        # ---------------- network dead ----------------
        phase['name'] = 'dead'
        stop_pwa()
        server_down = True
        ctx.set_offline(True)

        spa_nav(page, 'spa-result', 'text=Submit Result',
                f'{BASE}/result', 'text=Form EC8A Result',
                require_flight=True)

        # P0 document fallback still holds offline (cold goto + reload).
        # The session is stashed first: with a stored session the login
        # page redirects to home on hydration and the form never appears.
        phase['name'] = 'doc-login'
        saved_session = page.evaluate(
            "localStorage.getItem('daura.session')")
        page.evaluate("localStorage.removeItem('daura.session')")
        page.goto(f'{BASE}/login', wait_until='domcontentloaded')
        page.wait_for_selector('input[type=tel]', timeout=15000)
        check('doc-login: /login served offline (P0 precache)', True)

        phase['name'] = 'doc-reload'
        page.evaluate(
            "s => localStorage.setItem('daura.session', s)", saved_session)
        page.reload(wait_until='domcontentloaded')
        # Login page may bounce to home once the restored session hydrates;
        # either render proves the document + chunks loaded from the SW.
        page.wait_for_function(
            """() => document.querySelector('input[type=tel]')
                || [...document.querySelectorAll('button')]
                     .some(b => (b.textContent || '').includes('Submit Result'))""",
            timeout=15000)
        login_doc = [e for e in events
                     if e['phase'] == 'doc-reload'
                     and urlparse(e['url']).path == '/login'
                     and e['kind'] == 'resp' and e['status'] == 200
                     and e['from_sw']]
        check('doc-reload: /login document re-served by SW', bool(login_doc),
              f'events: {[e for e in events if e["phase"] == "doc-reload"]}')

        # Browser back after a reload is a cross-document traversal in
        # Chrome: the entry was pushState'd by a previous document instance,
        # so the router's in-memory cache cannot serve it and the navigation
        # reloads. Offline that must land on the P0 document fallback (SW
        # precache for known routes; the navigate-rule NetworkFirst cache
        # for any future route visited online once). Forward client navs —
        # the case the flight cache owns — are proven by spa-result above.
        phase['name'] = 'back-document'
        page.go_back(wait_until='commit')
        page.wait_for_url(f'{BASE}/result', timeout=15000)
        page.wait_for_selector('text=Form EC8A Result', timeout=15000)
        evs = [e for e in events if e['phase'] == 'back-document']
        doc_hit = [e for e in evs
                   if urlparse(e['url']).path == '/result'
                   and e['kind'] == 'resp' and e['status'] == 200
                   and e['from_sw']]
        check('back-document: offline back lands on /result via SW document '
              'fallback', bool(doc_hit), f'events: {evs}')

        # Finally: forward to home again from the result page.
        spa_nav(page, 'spa-home', 'button:has-text("checklist")',
                f'{BASE}/', 'text=Submit Result')

        # ---------------- recovery ----------------
        phase['name'] = 'recover'
        ctx.set_offline(False)
        stop_pwa()
        start_pwa()
        check('pwa restarted, first chunk 200', first_chunk_ok())

        with page.expect_response(
            lambda r: 'submissions/mine' in r.url and r.status == 200,
            timeout=20000,
        ):
            page.goto(f'{BASE}/', wait_until='domcontentloaded')
        page.wait_for_selector('text=Submit Result', timeout=15000)
        check('online recovery: /mine 200 after network returns', True)
    finally:
        if server_down and not pids_on(3100):
            ctx.set_offline(False)
            start_pwa()
        browser.close()

check('zero page errors', not pageerrors, '; '.join(pageerrors[:3]))

passed = sum(1 for _, ok in results if ok)
failed = [n for n, ok in results if not ok]
print(f'\n{{"passed": {passed}, "failed": {len(failed)}}}')
if failed:
    for n in failed:
        print('  FAILED:', n)
    raise SystemExit(1)
print('ALL PASS')
