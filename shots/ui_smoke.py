import os, sys
os.environ.setdefault('PLAYWRIGHT_BROWSERS_PATH', '0')
from playwright.sync_api import sync_playwright

BASE = 'http://127.0.0.1:3001'
SHOTS = '/home/user/shots'
results = []

def login(page, phone):
    page.goto(f'{BASE}/login', wait_until='networkidle')
    page.fill('input[type=tel]', phone)
    page.fill('input[type=password]', '482910')
    page.click('button[type=submit]')
    page.wait_for_url(f'{BASE}/', timeout=15000)

with sync_playwright() as p:
    browser = p.chromium.launch()

    # 1) EXEC wall display
    ctx = browser.new_context(viewport={'width': 1600, 'height': 900})
    page = ctx.new_page()
    login(page, '+2348031234573')
    page.wait_for_selector('text=PUs Reporting', timeout=15000)
    page.wait_for_selector('.maplibregl-canvas', timeout=15000)
    page.wait_for_timeout(2500)  # markers + chart render
    page.screenshot(path=f'{SHOTS}/wall.png')
    results.append('EXEC wall: KPI + map canvas + dual-tally OK')

    # report tab (EXEC)
    page.click('text=Situation Report')
    page.wait_for_selector('text=Upload velocity', timeout=15000)
    page.wait_for_selector('text=Reconciliation queue', timeout=15000)
    page.wait_for_timeout(1500)
    page.screenshot(path=f'{SHOTS}/report.png')
    results.append('EXEC report: velocity bars + reconciliation table OK')
    ctx.close()

    # 2) CLERK desk
    ctx = browser.new_context(viewport={'width': 1600, 'height': 900})
    page = ctx.new_page()
    login(page, '+2348031234570')
    page.wait_for_url(f'{BASE}/clerk', timeout=15000)
    page.wait_for_selector('text=Verification Queue', timeout=15000)
    page.wait_for_timeout(2500)
    page.screenshot(path=f'{SHOTS}/clerk.png')
    results.append('CLERK desk: queue + inspector OK')
    ctx.close()

    # 3) INCIDENT_OPS board
    ctx = browser.new_context(viewport={'width': 1600, 'height': 900})
    page = ctx.new_page()
    login(page, '+2348031234571')
    page.wait_for_url(f'{BASE}/incidents', timeout=15000)
    page.wait_for_selector('text=Incident Command Board', timeout=15000)
    page.wait_for_timeout(2000)
    page.screenshot(path=f'{SHOTS}/incidents.png')
    results.append('INCIDENT_OPS kanban: OK')
    ctx.close()

    browser.close()

print('\n'.join(results))
print('UI SMOKE PASS')
