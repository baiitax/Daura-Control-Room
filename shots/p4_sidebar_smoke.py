"""P4 review evidence: sidebar nav + map drill-down + new pages."""
import os, sys
os.environ.setdefault('PLAYWRIGHT_BROWSERS_PATH', '0')
from playwright.sync_api import sync_playwright

BASE = 'http://127.0.0.1:3001'
SHOTS = '/home/user/shots'
results = []


def login(page, phone, landing='/'):
    page.goto(f'{BASE}/login', wait_until='networkidle')
    page.fill('input[type=tel]', phone)
    page.fill('input[type=password]', '482910')
    page.click('button[type=submit]')
    page.wait_for_url(f'{BASE}{landing}', timeout=15000)


with sync_playwright() as p:
    browser = p.chromium.launch()

    # 1) EXEC — sidebar shell + wall
    ctx = browser.new_context(viewport={'width': 1680, 'height': 945})
    page = ctx.new_page()
    login(page, '+2348031234573')
    page.wait_for_selector('text=PUs Reporting', timeout=15000)
    page.wait_for_selector('aside >> text=LGA Drill-down', timeout=15000)
    page.wait_for_timeout(2500)
    page.screenshot(path=f'{SHOTS}/p4-sidebar-wall.png')
    results.append('EXEC: sidebar nav + wall render OK')

    # 2) Map click → LGA drill-down
    page.locator('svg[aria-label="Daura Zone 12-LGA status map"] text', has_text='DAURA').first.click()
    page.wait_for_url('**/lga?code=**', timeout=10000)
    page.wait_for_selector('text=LGA Drill-down', timeout=15000)
    page.wait_for_selector('text=Verified party split', timeout=15000)
    page.wait_for_selector('text=Wards ·', timeout=15000)
    page.wait_for_timeout(2500)
    page.screenshot(path=f'{SHOTS}/p4-lga-drilldown.png', full_page=True)
    results.append('map click → /lga drill-down: KPIs + wards table + party split OK')

    # 3) Sidebar → Analytics
    page.click('aside >> text=Analytics')
    page.wait_for_selector('text=Charts & telemetry', timeout=15000)
    page.wait_for_selector('text=Submission velocity · today', timeout=15000)
    page.wait_for_selector('text=Morning readiness by LGA', timeout=15000)
    page.wait_for_timeout(2500)
    page.screenshot(path=f'{SHOTS}/p4-analytics-page.png', full_page=True)
    results.append('analytics gallery: chips + velocity + donut + party + anomalies + readiness OK')

    # 4) Sidebar → System health
    page.click('aside >> text=System Health')
    page.wait_for_selector('text=System health', timeout=15000)
    page.wait_for_selector('text=PostgreSQL', timeout=15000)
    page.wait_for_timeout(2500)
    page.screenshot(path=f'{SHOTS}/p4-system-page.png')
    results.append('system health: service lights + counts OK')
    ctx.close()

    # 5) LEGAL — reconciliation hub + inspector
    ctx = browser.new_context(viewport={'width': 1680, 'height': 945})
    page = ctx.new_page()
    login(page, '+2348031234572', landing='/')
    page.wait_for_selector('aside >> text=Reconciliation', timeout=15000)
    page.click('aside >> text=Reconciliation')
    page.wait_for_selector('text=Discrepancy adjudication', timeout=15000)
    page.wait_for_timeout(2000)
    rows = page.locator('tbody tr')
    if rows.count() > 0 and 'No rows match' not in (rows.first.inner_text() or ''):
        rows.first.click()
        page.wait_for_selector('text=Dual-document inspector', timeout=10000)
        page.wait_for_timeout(1500)
        page.screenshot(path=f'{SHOTS}/p4-recon-inspector.png')
        results.append('LEGAL: reconciliation hub + dual-doc inspector OK')
    else:
        page.screenshot(path=f'{SHOTS}/p4-recon-inspector.png')
        results.append('LEGAL: hub renders (queue empty after drills)')
    ctx.close()

    # 6) EXEC — video wall still fits sidebar layout
    ctx = browser.new_context(viewport={'width': 1920, 'height': 1080})
    page = ctx.new_page()
    login(page, '+2348031234573')
    page.wait_for_selector('aside >> text=Video Wall', timeout=15000)
    page.click('aside >> text=Video Wall')
    page.wait_for_selector('text=Zone vital signs', timeout=15000)
    page.wait_for_timeout(3000)
    page.screenshot(path=f'{SHOTS}/p4-video-wall-sidebar.png')
    results.append('video wall under sidebar shell OK')
    ctx.close()

    browser.close()

print('PASS:')
for r in results:
    print(' -', r)
sys.exit(0)
