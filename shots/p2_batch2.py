"""P2 batch 2 gate — P2-9 … P2-13 on the live stack.

  P2-9  opening the result form clears `daura.result.done` (new entry
        session) and shows the "Last submitted" strip from the P1-4
        receipt; the checklist flips back to "Awaiting upload".
  P2-10 screen wake lock requested while the home screen has a session —
        headless Chromium denies it (NotAllowedError), so the gate accepts
        data-wake-lock ∈ {held, denied} but requires the attribute to be
        present (proves the request path ran).
  P2-11 weak-signal badge prefills from the outbox: a pending result →
        `RES …` (figures from the stuck row), no result → `IN <pu>`.
        Forced by killing the PWA server (transport failures flip the
        badge to weak) and rewriting nextAt so both failures land fast.
  P2-12 daylight contrast: computed styles assert slate-700 labels and
        slate-600 secondary text on home and result.
  P2-13 wipe localStorage milestones → reload online → the checklist
        rehydrates from GET /api/v1/field/status (server-derived), and
        the endpoint itself answers with the PU's milestone types.

Run:  PLAYWRIGHT_BROWSERS_PATH=0 python3 shots/p2_batch2.py
"""
import json
import os
import re
import signal
import subprocess
import time
import uuid

from playwright.sync_api import sync_playwright

BASE = 'http://127.0.0.1:3100'
results = []
pageerrors = []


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


def chunk_ok():
    html = sh('curl -s -m5 http://127.0.0.1:3100/login')
    m = re.search(r'/_next/static/chunks/[a-z0-9]+-[a-f0-9]+\.js', html)
    if not m:
        return False
    code = sh(
        f"curl -s -m5 -o /dev/null -w '%{{http_code}}' 'http://127.0.0.1:3100{m.group(0)}'"
    ).strip()
    return code == '200'


IDB_PUT_RESULT = """(row) => new Promise((resolve, reject) => {
  const req = indexedDB.open('daura-command-pwa');
  req.onsuccess = () => {
    const db = req.result;
    const tx = db.transaction('outbox', 'readwrite');
    tx.objectStore('outbox').put(row);
    tx.oncomplete = () => { db.close(); resolve(true); };
    tx.onerror = () => reject(tx.error);
  };
  req.onerror = () => reject(req.error);
})"""

IDB_DUE = """() => new Promise((resolve, reject) => {
  const req = indexedDB.open('daura-command-pwa');
  req.onsuccess = () => {
    const db = req.result;
    const tx = db.transaction('outbox', 'readwrite');
    const store = tx.objectStore('outbox');
    const get = store.getAll();
    get.onsuccess = () => {
      for (const row of get.result) {
        if (row.kind === 'result') { row.nextAt = 0; store.put(row); }
      }
    };
    tx.oncomplete = () => { db.close(); resolve(true); };
    tx.onerror = () => reject(tx.error);
  };
  req.onerror = () => reject(req.error);
})"""

IDB_DELETE = """(id) => new Promise((resolve, reject) => {
  const req = indexedDB.open('daura-command-pwa');
  req.onsuccess = () => {
    const db = req.result;
    const tx = db.transaction('outbox', 'readwrite');
    tx.objectStore('outbox').delete(id);
    tx.oncomplete = () => { db.close(); resolve(true); };
    tx.onerror = () => reject(tx.error);
  };
  req.onerror = () => reject(req.error);
})"""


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


with sync_playwright() as p:
    browser = p.chromium.launch()
    ctx = browser.new_context(
        viewport={'width': 390, 'height': 844},
        geolocation={'latitude': 13.5359, 'longitude': 8.8163},
        permissions=['geolocation'],
    )
    page = ctx.new_page()
    page.on('pageerror', lambda e: pageerrors.append(str(e)[:300]))

    if not pids_on(3100):
        start_pwa()

    login(page)

    # ---- P2-10: wake lock requested on home ----
    wl = page.evaluate('document.documentElement.dataset.wakeLock ?? null')
    check('P2-10: wake lock path ran (held on device / denied headless)',
          wl in ('held', 'denied'), f'data-wake-lock={wl!r}')

    # ---- P2-13: server-derived milestones after a local wipe ----
    page.evaluate("localStorage.removeItem('daura.milestones')")
    page.reload(wait_until='networkidle')
    page.wait_for_selector('text=Submit Result', timeout=15000)
    page.wait_for_timeout(1200)  # merge effect round-trip
    merged = page.evaluate(
        "JSON.parse(localStorage.getItem('daura.milestones') || '{}')")
    check('P2-13: local milestones rehydrated from the server',
          'CHECK_IN' in merged and 'INEC_ARRIVED' in merged, f'merged={merged}')
    check('P2-13: checklist renders server ticks',
          '✓' in page.locator('li', has_text='Check In').inner_text(),
          page.locator('li', has_text='Check In').inner_text())
    status_total = page.evaluate(
        """async () => {
          const s = JSON.parse(localStorage.getItem('daura.session'));
          const r = await fetch('/api/v1/field/status', {
            headers: { Authorization: 'Bearer ' + s.access_token },
          });
          const d = await r.json();
          return { status: r.status, total: d.total, types: (d.items || []).map(i => i.event_type) };
        }""")
    check('P2-13: GET /field/status 200 with milestone types',
          status_total['status'] == 200 and status_total['total'] >= 2
          and 'INEC_ARRIVED' in status_total['types'], str(status_total))

    # ---- P2-12: daylight contrast (home) ----
    # Tailwind v4 compiles the palette to oklch: slate-700 =
    # oklch(0.372 0.044 257.287), slate-600 = oklch(0.446 0.043 257.281).
    SLATE_700 = 'oklch(0.372 0.044 257.287)'
    SLATE_600 = 'oklch(0.446 0.043 257.281)'
    colors = page.evaluate(
        """() => {
          const h2 = document.querySelector('h2');
          const meta = [...document.querySelectorAll('header p.truncate')]
            .find(p => (p.textContent || '').includes('\u00b7'));
          const logout = [...document.querySelectorAll('header button')]
            .find(b => (b.textContent || '').includes('Log out'));
          const rgb = (el) => el ? getComputedStyle(el).color : null;
          return { h2: rgb(h2), meta: rgb(meta), logout: rgb(logout) };
        }""")
    check('P2-12: home checklist title is slate-700',
          colors['h2'] == SLATE_700, str(colors))
    check('P2-12: header meta + logout are slate-600',
          colors['meta'] == SLATE_600 and colors['logout'] == SLATE_600,
          str(colors))

    # ---- P2-9: full submit, then flag reset + last-submitted strip ----
    page.click('text=Submit Result')
    page.wait_for_url(f'{BASE}/result', timeout=15000)
    page.wait_for_selector('text=Form EC8A Result', timeout=15000)

    # result-page contrast while we are here
    label_color = page.evaluate(
        """() => {
          const span = [...document.querySelectorAll('label span')]
            .find(s => (s.textContent || '').includes('Accredited'));
          return span ? getComputedStyle(span).color : null;
        }""")
    check('P2-12: result field label is slate-700',
          label_color == SLATE_700, f'label={label_color!r}')

    inputs = page.locator('input[type=number]')
    values = ['100', '80', '5', '40', '20', '10', '10', '0']
    for i, v in enumerate(values):
        inputs.nth(i).fill(v)
    page.locator('input[type=file]').set_input_files('/tmp/ec8a_p2b.png')
    page.wait_for_selector('text=KB Ready', timeout=25000)
    page.click('button:text-is("Submit Result")')
    page.wait_for_url(f'{BASE}/', timeout=15000)
    page.wait_for_selector('[data-testid=receipt]:has-text("100")', timeout=25000)
    check('P2-9: submit sets the done flag (checklist shows Submitted)',
          '✓ Submitted' in page.locator('li', has_text='Submit Result').inner_text(),
          page.locator('li', has_text='Submit Result').inner_text())

    page.click('text=Submit Result')
    page.wait_for_url(f'{BASE}/result', timeout=15000)
    page.wait_for_selector('[data-testid=last-submitted]', timeout=10000)
    strip = page.locator('[data-testid=last-submitted]').inner_text()
    check('P2-9: last-submitted strip shows the previous figures',
          '100' in strip and '80' in strip, strip.replace('\n', ' | '))
    check('P2-9: opening the form reset the done flag',
          page.evaluate("localStorage.getItem('daura.result.done')") is None)
    page.click('button:has-text("checklist")')
    page.wait_for_url(f'{BASE}/', timeout=15000)
    check('P2-9: checklist back to Awaiting upload after reset',
          'Awaiting upload' in page.locator('li', has_text='Submit Result').inner_text(),
          page.locator('li', has_text='Submit Result').inner_text())

    # ---- P2-11: weak-signal SMS prefill by outbox contents ----
    # Server dies FIRST: transport failures keep the row `pending` (a live
    # server would 4xx the synthetic payload and park it as `failed`,
    # which steers every badge tap into the drawer instead of SMS).
    stop_pwa()
    row_id = str(uuid.uuid4())
    page.evaluate(IDB_PUT_RESULT, {
        'id': row_id,
        'kind': 'result',
        'state': 'pending',
        'payload': {
            'client_event_id': row_id,
            'pu_code': '20/10/01/004',
            'accredited_voters': 250,
            'valid_votes': 200,
            'rejected_votes': 5,
            'party_scores': {'APC': 100, 'PDP': 50, 'NNPP': 30, 'LP': 10, 'OTHERS': 10},
            'client_timestamp': '2026-12-17T21:00:00.000Z',
        },
        'attempts': 0,
        'nextAt': 0,
        'ts': int(time.time() * 1000),
    })
    badge = page.locator('button[aria-live=polite]').first
    try:
        # click until the badge reports weak (2 transport failures), then
        # one more click opens the composer with the outbox-driven prefill
        for _ in range(12):
            if 'Weak Signal' in badge.inner_text():
                break
            badge.click()
            page.wait_for_timeout(400)
            page.evaluate(IDB_DUE)  # skip the backoff window deterministically
        check('P2-11: badge entered weak mode with server down',
              'Weak Signal' in badge.inner_text(), badge.inner_text())
        badge.click()
        page.wait_for_function(
            "() => !!document.documentElement.dataset.weakSms", timeout=10000)
        body = page.evaluate('document.documentElement.dataset.weakSms')
        check('P2-11: pending result prefills RES with its figures',
              body.startswith('RES 250 100 50 30 20 5'), f'body={body!r}')

        page.evaluate(IDB_DELETE, row_id)
        page.evaluate("delete document.documentElement.dataset.weakSms")
        badge.click()
        page.wait_for_function(
            "() => !!document.documentElement.dataset.weakSms", timeout=10000)
        body = page.evaluate('document.documentElement.dataset.weakSms')
        check('P2-11: no unsent result falls back to IN <pu>',
              body == 'IN 20/10/01/004', f'body={body!r}')
    finally:
        if not pids_on(3100):
            start_pwa()

    check('pwa restarted, first chunk 200', chunk_ok())
    page.goto(f'{BASE}/', wait_until='domcontentloaded')
    page.wait_for_selector('text=Submit Result', timeout=15000)
    check('zero page errors', not pageerrors, '; '.join(pageerrors[:3]))
    browser.close()

passed = sum(1 for _, ok in results if ok)
failed = [n for n, ok in results if not ok]
print(f'\n{{"passed": {passed}, "failed": {len(failed)}}}')
if failed:
    for n in failed:
        print('  FAILED:', n)
    raise SystemExit(1)
print('ALL PASS')
