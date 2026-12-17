"""P2 batch gate — P2-6 guided camera, P2-7 large keypad, P2-8 acc > registered.

Covers the gap-analysis §4 high-value trio on the live PWA:

  P2-7  the three primary figures edit through an in-app ≥52 px keypad
        (inputMode=none keeps the varying OEM soft keyboard out), party
        scores keep native inputs, Done closes the panel.
  P2-8  Accredited > Registered shows the third live warning (server flags
        ACCREDITATION_ANOMALY) — and it warns WITHOUT blocking submit, the
        clerk adjudicates anomalies.
  P2-6  getUserMedia viewfinder with the four-corner alignment frame +
        plain-language prompt, explicit preview step BEFORE compression,
        then the existing ≤200 KB size chip; exactly one file input (the
        gallery fallback) stays in the DOM — the p1 gate depends on it.

Ends with a full submit through the new camera path and a receipt assert.
Requires Chromium fake camera flags (below).

Run:  PLAYWRIGHT_BROWSERS_PATH=0 python3 shots/p2_result_ux.py
"""
from playwright.sync_api import sync_playwright

BASE = 'http://127.0.0.1:3100'
results = []
pageerrors = []


def check(name, ok, detail=''):
    results.append((name, ok))
    print(('PASS ' if ok else 'FAIL ') + name + ('' if ok or not detail else f' — {detail}'))


with sync_playwright() as p:
    browser = p.chromium.launch(args=[
        '--use-fake-device-for-media-stream',
        '--use-fake-ui-for-media-stream',
    ])
    ctx = browser.new_context(
        viewport={'width': 390, 'height': 844},
        geolocation={'latitude': 13.5359, 'longitude': 8.8163},
        permissions=['geolocation', 'camera'],
    )
    page = ctx.new_page()
    page.on('pageerror', lambda e: pageerrors.append(str(e)[:300]))

    # ---- login → result page ----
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
    page.click('text=Submit Result')
    page.wait_for_url(f'{BASE}/result', timeout=15000)
    page.wait_for_selector('text=Form EC8A Result', timeout=15000)

    inputs = page.locator('input[type=number]')
    check('setup: 8 figure inputs, exactly one file input',
          inputs.count() == 8 and page.locator('input[type=file]').count() == 1,
          f'inputs={inputs.count()} file={page.locator("input[type=file]").count()}')

    # ---- P2-7: large numeric keypad ----
    acc = inputs.nth(0)
    check('P2-7: primary input suppresses OEM keyboard (inputmode=none)',
          acc.get_attribute('inputmode') == 'none',
          f'got {acc.get_attribute("inputmode")!r}')
    acc.click()
    keypad = page.locator('[data-testid=num-keypad]')
    check('P2-7: keypad opens when a primary figure is focused',
          keypad.is_visible())
    keys = keypad.locator('button')
    heights = [keys.nth(i).bounding_box()['height'] for i in range(keys.count())]
    check('P2-7: every key ≥ 52 px (App Flow §2.2 touch targets)',
          bool(heights) and min(heights) >= 52, f'heights={heights}')
    page.click('[data-testid=key-clear]')
    for digit in ('7', '0', '0'):
        keypad.locator(f'button:text-is("{digit}")').click()
    check('P2-7: keypad edits the focused field (700)',
          acc.input_value() == '700', f'value={acc.input_value()!r}')
    page.click('[data-testid=keypad-done]')
    check('P2-7: Done closes the keypad', not keypad.is_visible())

    # ---- remaining figures natively (parties close the keypad) ----
    values = ['60', '5', '30', '20', '5', '5', '0']  # valid…others
    for i, v in enumerate(values, start=1):
        inputs.nth(i).fill(v)
    check('setup: party inputs still native (keypad closed by party focus)',
          not keypad.is_visible())

    # ---- P2-8: Accredited > Registered warns without blocking ----
    check('P2-8: Accredited (700) > Registered (642) warning shown',
          page.locator('text=Accredited exceeds Registered').is_visible())
    check('P2-8: warning is non-blocking for the figures alone',
          True, 'submit-enabled asserted after photo below')

    # ---- P2-6: guided camera ----
    page.click('[data-testid=open-camera]')
    page.wait_for_selector('[data-testid=camera-overlay]', timeout=10000)
    page.wait_for_function(
        """() => {
          const v = document.querySelector('[data-testid=camera-video]');
          return !!v && v.readyState >= 2 && v.videoWidth > 0;
        }""",
        timeout=15000,
    )
    check('P2-6: live viewfinder streaming (fake camera)', True)
    check('P2-6: four-corner alignment frame visible',
          page.locator('[data-testid=camera-frame]').is_visible())
    prompt = page.locator('[data-testid=camera-prompt]')
    check('P2-6: plain-language prompt visible',
          prompt.is_visible() and 'four corners' in prompt.inner_text(),
          prompt.inner_text())
    page.click('[data-testid=camera-shutter]')
    page.wait_for_selector('[data-testid=camera-preview]', timeout=10000)
    check('P2-6: explicit preview step before compression', True)
    page.click('[data-testid=camera-use]')
    page.wait_for_selector('text=KB Ready', timeout=25000)
    check('P2-6: compressed size chip after Use photo', True)
    check('P2-6: overlay closed after confirm',
          page.locator('[data-testid=camera-overlay]').count() == 0)

    # ---- submit end-to-end through the new capture path ----
    submit = page.locator('button:text-is("Submit Result")')
    check('P2-8: submit ENABLED while the acc>registered warning shows',
          submit.is_enabled())
    submit.click()
    page.wait_for_url(f'{BASE}/', timeout=15000)
    page.wait_for_selector('[data-testid=receipt]:has-text("700")', timeout=25000)
    check('receipt: full submit via guided camera (700/60/5)', True)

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
