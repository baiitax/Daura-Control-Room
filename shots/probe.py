import os
os.environ.setdefault('PLAYWRIGHT_BROWSERS_PATH', '0')
from playwright.sync_api import sync_playwright
BASE='http://127.0.0.1:3100'
with sync_playwright() as p:
    b = p.chromium.launch()
    ctx = b.new_context(viewport={'width':390,'height':844})
    page = ctx.new_page()
    msgs=[]
    page.on('console', lambda m: msgs.append(f'[{m.type}] {m.text[:200]}'))
    page.on('pageerror', lambda e: msgs.append(f'[pageerror] {str(e)[:200]}'))
    page.goto(f'{BASE}/login', wait_until='networkidle')
    page.fill('input[type=tel]','+2348031234575')
    page.fill('input[type=password]','482910')
    page.click('button[type=submit]')
    try:
        page.wait_for_url(f'{BASE}/', timeout=8000)
        print('login: ok')
    except Exception as e:
        fp = page.evaluate("() => localStorage.getItem('daura.fp')")
        print('login failed, fp=', bool(fp), 'err=', page.locator('[role=alert]').inner_text() if page.locator('[role=alert]').count() else 'n/a')
        import subprocess
        if fp:
            subprocess.run(['/home/user/.cache/pgstack/bin/psql','postgresql://daura@127.0.0.1:5433/daura_command','-c',
              f"UPDATE users SET device_fingerprint='{fp}' WHERE phone_e164='+2348031234575'"],check=True,capture_output=True)
            page.click('button[type=submit]')
            page.wait_for_url(f'{BASE}/', timeout=15000)
            print('login retry: ok')
    print('onLine=', page.evaluate("() => navigator.onLine"))
    print('controller=', page.evaluate("() => !!navigator.serviceWorker.controller"))
    page.get_by_role('button', name='Submit Result').click()
    try:
        page.wait_for_url(f'{BASE}/result', timeout=10000)
        print('nav /result: ok, url=', page.url)
    except Exception as e:
        print('nav /result FAILED:', str(e)[:300])
    for m in msgs[-10:]: print(m)
    b.close()
