"""P1 E2E: commit receipt (SHA + flags) + failed-outbox drawer + reauth reset.

Run: PLAYWRIGHT_BROWSERS_PATH=0 python3 shots/p1_receipt_outbox.py
Expects live :3100 (field PWA), :4001 (field API), PG, Redis, s3mock.
"""
import json
import sys
import uuid
from PIL import Image, ImageDraw
from playwright.sync_api import sync_playwright

BASE = 'http://127.0.0.1:3100'
FP = 'sha256-android-9f8e7d6c5b4a'
PU = '20/10/01/004'
OUT: dict = {'pass': [], 'fail': []}
page_errors: list[str] = []


def check(name: str, ok: bool, detail: str = '') -> None:
    (OUT['pass'] if ok else OUT['fail']).append(name if ok else f'{name}: {detail}')
    print(('PASS ' if ok else 'FAIL ') + name + (f' — {detail}' if detail and not ok else ''))


# Sample Form EC8A-ish photo for the file input
img = Image.new('RGB', (320, 440), 'white')
d = ImageDraw.Draw(img)
d.rectangle([8, 8, 311, 431], outline='black', width=3)
for y in range(60, 400, 34):
    d.line([24, y, 296, y], fill='black', width=1)
d.line([40, 410, 150, 414], fill='black', width=2)
img.save('/tmp/ec8a_p1.png')

IDB_INJECT = """(rows) => new Promise((resolve, reject) => {
  const req = indexedDB.open('daura-command-pwa');
  req.onsuccess = () => {
    const db = req.result;
    const tx = db.transaction('outbox', 'readwrite');
    const store = tx.objectStore('outbox');
    for (const row of rows) store.put(row);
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


def row(kind: str, payload: dict, *, ts: int, state: str = 'failed',
        last_error: str = 'NETWORK: Session expired', attempts: int = 3) -> dict:
    cid = payload.setdefault('client_event_id', str(uuid.uuid4()))
    return {
        'id': cid, 'kind': kind, 'state': state, 'payload': payload,
        'attempts': attempts, 'nextAt': 1, 'lastError': last_error, 'ts': ts,
    }


with sync_playwright() as p:
    browser = p.chromium.launch()
    ctx = browser.new_context(
        viewport={'width': 390, 'height': 844},
        geolocation={'latitude': 13.5359, 'longitude': 8.8163},  # ~55 km → GEOFENCE_DRIFT
        permissions=['geolocation'],
    )
    page = ctx.new_page()
    page.on('pageerror', lambda e: page_errors.append(str(e)[:300]))

    # --- login -----------------------------------------------------------
    page.goto(f'{BASE}/login', wait_until='networkidle')
    page.wait_for_timeout(600)
    page.evaluate(f"localStorage.setItem('daura.fp', '{FP}')")
    page.locator('input[type=tel]').fill('+2348031234567')
    page.locator('input[type=password]').press_sequentially('482910', delay=20)
    page.click('button[type=submit]')
    page.wait_for_url(f'{BASE}/', timeout=15000)
    page.wait_for_timeout(2500)
    check('login', True)

    # --- submit a result with drift GPS ----------------------------------
    page.goto(f'{BASE}/result', wait_until='networkidle')
    page.wait_for_timeout(600)
    fills = {'250': 'accredited', '200': 'valid', '5': 'rejected'}
    inputs = page.locator('input[type=number]')
    # order: accredited, valid, rejected, apc, pdp, nnpp, lp, others
    values = ['250', '200', '5', '100', '50', '30', '10', '10']
    for i, v in enumerate(values):
        inputs.nth(i).fill(v)
    page.locator('input[type=file]').set_input_files('/tmp/ec8a_p1.png')
    page.wait_for_selector('text=KB Ready', timeout=20000)
    page.click('button:has-text("Submit Result")')
    page.wait_for_url(f'{BASE}/', timeout=15000)

    # receipt: wait for THIS submission's figures (drain → confirmed flash →
    # load+server refresh), then assert sha/flags/status on the fresh card.
    try:
        page.wait_for_selector('[data-testid=receipt]', timeout=8000)
        check('receipt card shown', True)
        page.wait_for_selector(
            '[data-testid=receipt]:has-text("250")', timeout=25000)
        receipt_txt = page.locator('[data-testid=receipt]').inner_text()
        check('receipt figures 250/200/5', '250' in receipt_txt and '200' in receipt_txt, receipt_txt[:120])
        check('receipt sha256', 'SHA-256' in receipt_txt, receipt_txt[:200])
        check('receipt GEOFENCE_DRIFT flag', 'GEOFENCE_DRIFT' in receipt_txt, receipt_txt[:300])
        check('receipt status chip', 'Awaiting clerk' in receipt_txt, receipt_txt[:200])
    except Exception as e:
        check('receipt card shown', False, str(e)[:200])
    page.screenshot(path='/home/user/shots/p1-receipt-home.png', full_page=True)

    badge = page.locator('button[aria-live=polite]')
    page.wait_for_function(
        "() => document.querySelector('button[aria-live=polite]')?.textContent?.includes('Synced')",
        timeout=15000)
    check('badge synced after drain', 'Synced' in badge.inner_text())

    # --- P1-3: inject two parked rows ------------------------------------
    now = page.evaluate('Date.now()')
    good = row('status', {
        'pu_code': PU, 'event_type': 'CHECK_IN',
        'client_timestamp': '2026-12-17T12:00:00.000Z',
    }, ts=now - 60_000)
    bad = row('status', {
        'pu_code': PU, 'event_type': 'BOGUS_EVENT',
        'client_timestamp': '2026-12-17T12:00:00.000Z',
    }, ts=now - 30_000, last_error='HTTP_422: event_type invalid')
    page.evaluate(IDB_INJECT, [good, bad])
    page.evaluate("window.dispatchEvent(new Event('online'))")
    page.wait_for_function(
        "() => document.querySelector('button[aria-live=polite]')?.textContent?.includes('attention')",
        timeout=10000)
    badge_txt = badge.inner_text()
    check('badge shows failed count', '2 item' in badge_txt, badge_txt)

    # --- drawer opens with both rows + error -----------------------------
    badge.click()
    page.wait_for_selector('[role=dialog]', timeout=5000)
    drawer = page.locator('[role=dialog]')
    page.wait_for_timeout(300)
    red_rows = drawer.locator('li.border-red-200')
    check('drawer lists 2 failed rows', red_rows.count() == 2, f"count={red_rows.count()}")
    check('drawer shows server error', 'HTTP_422' in drawer.inner_text(), drawer.inner_text()[:200])
    page.screenshot(path='/home/user/shots/p1-outbox-drawer.png', full_page=True)

    # --- Retry all: good drains, bad parks again -------------------------
    drawer.locator('button:has-text("Retry all failed")').click()
    # One condition covering the whole sequence: retryAll refresh (rows 2→1),
    # good row drains, poison re-parks, "Confirmed by HQ" flash expires —
    # only badge=attention AND rows=1 is the settled end state.
    page.wait_for_function(
        """() => {
      const badge = document.querySelector('button[aria-live=polite]')?.textContent ?? '';
      const rows = document.querySelectorAll('[role=dialog] li.border-red-200').length;
      return badge.includes('attention') && rows === 1;
    }""",
        timeout=15000)
    red_rows = page.locator('[role=dialog] li.border-red-200')
    check('after retry-all only poison remains', red_rows.count() == 1, f"count={red_rows.count()}")
    check('badge back to 1 failed', '1 item' in badge.inner_text(), badge.inner_text())

    # --- per-row retry: poison fails again (visible, not silent) ---------
    red_rows.first.locator('button:has-text("Retry")').click()
    page.wait_for_timeout(2500)
    still_rows = page.locator('[role=dialog] li.border-red-200')
    check('poison retry re-parks with error', still_rows.count() == 1,
          f"count={still_rows.count()}")
    row_txt = still_rows.first.inner_text() if still_rows.count() else ''
    # The retry replaces the injected error with the SERVER's real response —
    # proof the row actually hit the API and re-parked.
    check('error text persists', 'VALIDATION_ERROR' in row_txt, row_txt[:160])

    # --- clear poison manually, badge recovers ---------------------------
    page.evaluate(IDB_DELETE, bad['id'])
    page.evaluate("window.dispatchEvent(new Event('online'))")
    page.wait_for_function(
        "() => document.querySelector('button[aria-live=polite]')?.textContent?.includes('Synced')",
        timeout=10000)
    check('badge synced after clearing poison', True)
    page.keyboard.press('Escape')
    page.locator('[role=dialog] button:has-text("Close")').click() if page.locator('[role=dialog]').count() else None
    page.wait_for_timeout(300)

    # --- reauth: parked auth-failure row drains on fresh login -----------
    parked = row('status', {
        'pu_code': PU, 'event_type': 'INEC_ARRIVED',
        'client_timestamp': '2026-12-17T12:05:00.000Z',
    }, ts=now - 10_000, last_error='REFRESH_FAILED: Session expired')
    page.evaluate(IDB_INJECT, [parked])
    page.evaluate("window.dispatchEvent(new Event('online'))")
    page.wait_for_function(
        "() => document.querySelector('button[aria-live=polite]')?.textContent?.includes('attention')",
        timeout=10000)
    check('parked auth row shows red badge', True)

    page.locator('button:has-text("Log out")').click()
    page.wait_for_url(f'{BASE}/login', timeout=10000)
    page.wait_for_timeout(500)
    page.locator('input[type=tel]').fill('+2348031234567')
    page.locator('input[type=password]').press_sequentially('482910', delay=20)
    page.click('button[type=submit]')
    page.wait_for_url(f'{BASE}/', timeout=15000)
    page.wait_for_function(
        "() => document.querySelector('button[aria-live=polite]')?.textContent?.includes('Synced')",
        timeout=20000)
    check('re-login auto-drained parked row (P1-3)', True)

    # --- receipt survives reload + server refresh ------------------------
    page.reload(wait_until='networkidle')
    page.wait_for_selector('[data-testid=receipt]', timeout=15000)
    txt = page.locator('[data-testid=receipt]').inner_text()
    check('receipt persists after reload', '250' in txt and 'SHA-256' in txt, txt[:150])
    page.screenshot(path='/home/user/shots/p1-receipt-after-reload.png', full_page=True)

    check('no page errors', not page_errors, '; '.join(page_errors[:3]))
    browser.close()

print(json.dumps({'passed': len(OUT['pass']), 'failed': OUT['fail']}, indent=1))
sys.exit(1 if OUT['fail'] else 0)
