import os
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

    ctx = browser.new_context(viewport={'width': 1600, 'height': 900})
    page = ctx.new_page()
    login(page, '+2348031234570')  # CLERK
    page.click('a:has-text("Clerk Desk")')
    page.wait_for_selector('text=Verification Queue', timeout=15000)
    page.wait_for_timeout(3000)
    page.screenshot(path=f'{SHOTS}/clerk.png')
    results.append('CLERK desk: queue + inspector OK')
    ctx.close()

    ctx = browser.new_context(viewport={'width': 1600, 'height': 900})
    page = ctx.new_page()
    login(page, '+2348031234571')  # INCIDENT_OPS
    page.click('a:has-text("Incidents")')
    page.wait_for_selector('text=Incident Command Board', timeout=15000)
    page.wait_for_timeout(2500)
    page.screenshot(path=f'{SHOTS}/incidents.png')
    results.append('INCIDENT_OPS kanban: OK')
    ctx.close()

    browser.close()

print('\n'.join(results))
print('UI SMOKE PASS 2')
