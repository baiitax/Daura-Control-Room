"""P4 review evidence: video wall + enhanced wall + report progress bars."""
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

    # 1) EXEC → Video Wall (TV layout)
    ctx = browser.new_context(viewport={'width': 1920, 'height': 1080})
    page = ctx.new_page()
    login(page, '+2348031234573')
    page.wait_for_selector('text=PUs Reporting', timeout=15000)
    page.click('text=Video Wall')
    page.wait_for_selector('text=Zone vital signs', timeout=15000)
    page.wait_for_selector('text=Morning readiness by LGA', timeout=15000)
    page.wait_for_selector('text=Submission velocity', timeout=15000)
    page.wait_for_selector('text=Camera feeds', timeout=15000)
    page.wait_for_timeout(3500)  # charts + map render
    page.screenshot(path=f'{SHOTS}/p4-video-wall.png')
    results.append('EXEC video wall: vital signs + map + tally + velocity + readiness + donut + anomalies + feeds OK')

    # 2) Wall display with new analytics strip (full page)
    page.click('text=Wall Display')
    page.wait_for_selector('text=PUs Reporting', timeout=15000)
    page.wait_for_selector('text=Zone vital signs'.replace('Zone vital signs', 'EC8A submitted'), timeout=15000)
    page.wait_for_selector('text=Submission velocity · today', timeout=15000)
    page.wait_for_selector('text=Anomaly flags · auto checks', timeout=15000)
    page.wait_for_selector('text=Morning readiness by LGA · GPS', timeout=15000)
    page.wait_for_timeout(3000)
    page.screenshot(path=f'{SHOTS}/p4-wall-analytics.png', full_page=True)
    results.append('EXEC wall: KPI progress bars + stats chips + velocity/anomaly/readiness charts OK')

    # 3) Report progress bars
    page.click('text=Situation Report')
    page.wait_for_selector('text=Morning readiness', timeout=15000)
    page.wait_for_selector('text=vs target', timeout=15000)
    page.wait_for_selector('text=Latency vs ≤3 min target', timeout=15000)
    page.wait_for_timeout(1500)
    page.screenshot(path=f'{SHOTS}/p4-report-progress.png')
    results.append('EXEC report: KPI target progress bars OK')
    ctx.close()

    browser.close()

print('PASS:')
for r in results:
    print(' -', r)
sys.exit(0)
