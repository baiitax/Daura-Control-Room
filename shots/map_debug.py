import os
os.environ.setdefault('PLAYWRIGHT_BROWSERS_PATH', '0')
from playwright.sync_api import sync_playwright

with sync_playwright() as p:
    browser = p.chromium.launch()
    page = browser.new_context(viewport={'width': 1600, 'height': 900}).new_page()
    msgs = []
    page.on('console', lambda m: msgs.append(f'[{m.type}] {m.text[:300]}'))
    page.on('pageerror', lambda e: msgs.append(f'[pageerror] {str(e)[:300]}'))
    page.goto('http://127.0.0.1:3001/login', wait_until='networkidle')
    page.fill('input[type=tel]', '+2348031234573')
    page.fill('input[type=password]', '482910')
    page.click('button[type=submit]')
    page.wait_for_url('http://127.0.0.1:3001/', timeout=15000)
    page.wait_for_timeout(4000)
    info = page.evaluate('''() => {
      const c = document.querySelector('.maplibregl-canvas');
      return { canvas: !!c, w: c?.width, h: c?.height };
    }''')
    print('canvas:', info)
    for m in msgs[-25:]:
        print(m)
    browser.close()
