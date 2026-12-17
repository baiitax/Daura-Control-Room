"""Live audit of the field PWA: console errors, SW state, manifest, key screens."""
import json, os, sys
from playwright.sync_api import sync_playwright

BASE = 'http://127.0.0.1:3100'
FP = 'sha256-android-9f8e7d6c5b4a'
errors: list[str] = []
report: dict = {}

with sync_playwright() as p:
    browser = p.chromium.launch()
    ctx = browser.new_context(viewport={'width': 390, 'height': 844}, is_mobile=True, has_touch=True)
    page = ctx.new_page()
    page.on('console', lambda m: errors.append(f'{m.type}: {m.text}') if m.type == 'error' else None)
    page.on('pageerror', lambda e: errors.append(f'pageerror: {e}'))

    # manifest + installability
    man = page.request.get(f'{BASE}/manifest.webmanifest')
    report['manifest_status'] = man.status
    report['manifest_icons'] = man.json().get('icons') if man.status == 200 else None
    report['sw_status'] = page.request.get(f'{BASE}/sw.js').status

    # login screen
    page.goto(f'{BASE}/login', wait_until='networkidle')
    page.screenshot(path='/home/user/shots/pwa-audit-login.png')
    report['login_title'] = page.title()

    # device fp pre-seed (matches bound account) then login
    page.evaluate(f"localStorage.setItem('daura.fp', '{FP}')")
    page.wait_for_selector('input[type=tel]', state='visible')
    page.wait_for_timeout(600)  # hydrate
    page.locator('input[type=tel]').fill('+2348031234567')
    page.locator('input[type=password]').press_sequentially('482910', delay=30)
    page.wait_for_timeout(300)
    assert page.locator('button[type=submit]').is_enabled(), 'sign-in still disabled'
    page.click('button[type=submit]')
    page.wait_for_url(f'{BASE}/', timeout=15000)
    page.wait_for_timeout(2500)
    page.screenshot(path='/home/user/shots/pwa-audit-home.png', full_page=True)
    report['badge'] = page.locator('button[aria-live=polite]').inner_text()
    report['checklist_items'] = page.locator('section ul li').count()

    # result page
    page.goto(f'{BASE}/result', wait_until='networkidle')
    page.wait_for_timeout(800)
    page.screenshot(path='/home/user/shots/pwa-audit-result.png', full_page=True)
    report['result_inputs'] = page.locator('input[type=number]').count()

    # SW + installability
    report['sw_controller'] = page.evaluate("!!navigator.serviceWorker.controller")
    report['sw_ready'] = page.evaluate(
        "navigator.serviceWorker.getRegistration().then(r => !!r && !!r.active)"
    )
    report['beforeinstallprompt_likely'] = bool(report['manifest_icons'])

    # offline behaviour: badge + nav
    # Verify the three route documents are in the SW precache (P0-1)
    report['precache_routes'] = page.evaluate(
        """async () => {
      const names = await caches.keys();
      const pre = names.find(n => n.includes('precache'));
      if (!pre) return [];
      const c = await caches.open(pre);
      const keys = await c.keys();
      return keys.map(k => new URL(k.url).pathname)
        .filter(p => !p.startsWith('/_next') && p !== '/manifest.webmanifest');
    }"""
    )
    # Cold offline launches of every route (no warming — straight from precache)
    ctx.set_offline(True)
    for route in ['/', '/login', '/result']:
        try:
            page.goto(f'{BASE}{route}', wait_until='domcontentloaded', timeout=8000)
            page.wait_for_timeout(500)
            body = page.locator('body').inner_text()[:70]
            report['offline' + (route if route != '/' else '_home')] = {'ok': True, 'body': body}
        except Exception as cold_err:
            report['offline' + (route if route != '/' else '_home')] = {'ok': False, 'err': str(cold_err)[:140]}
    page.screenshot(path='/home/user/shots/pwa-audit-offline.png', full_page=True)
    ctx.set_offline(False)

    browser.close()

report['console_errors'] = errors
print(json.dumps(report, indent=2))
