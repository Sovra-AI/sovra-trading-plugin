"""UI journeys against a bounded fake host. Native host/MCP checks live in SovraHarness."""
import asyncio
import copy
import json
import os
import re
from pathlib import Path
from playwright.async_api import async_playwright, expect

ROOT = Path(__file__).resolve().parents[1]
ORIGIN = 'http://sovra-workspace.test/'

class Host:
    def __init__(self):
        self.value = {}
        self.revision = 0
        self.calls = []
        self.fail_save = False
        self.fail_data = False
        self.import_price = 100
        self.gate = asyncio.Event()
        self.gate.set()

    async def call(self, source, method, arguments):
        if method == 'read':
            return {'revision': self.revision, 'value': copy.deepcopy(self.value)}
        if method == 'save':
            value, revision = arguments
            if self.fail_save:
                self.fail_save = False
                raise RuntimeError('Test save failure')
            if revision != self.revision:
                raise RuntimeError('Changed on another device')
            assert len(json.dumps(value).encode()) < 65536
            self.value = copy.deepcopy(value)
            self.revision += 1
            return {'revision': self.revision, 'value': copy.deepcopy(value)}
        name, args = arguments
        self.calls.append((name, args))
        assert len(json.dumps(args).encode()) <= 16384
        if name == 'market.market_history':
            await self.gate.wait()
            if self.fail_data:
                raise RuntimeError('Test provider unavailable')
            size = {'1mo': 22, '3mo': 64, '6mo': 120, '1y': 250}[args['range']]
            return json.dumps({'provider': 'frankfurter', 'status': 'reference', 'symbol': args['symbol'], 'currency': 'USD', 'points': [{'time': 1767225600 + i * 86400, 'close': 1.05 + i * .0001} for i in range(size)]})
        assert name == 'yahoo.import_yahoo_csv', name
        if args['csv'] == 'invalid':
            raise RuntimeError('Invalid CSV')
        return json.dumps({'provider': 'yahoo-finance', 'status': 'historical', 'symbol': args['symbol'], 'currency': args['currency'], 'bars': [{'time': 1767225600 + i * 86400, 'open': self.import_price+i, 'high': self.import_price+2+i, 'low': self.import_price-1+i, 'close': self.import_price+1+i, 'volume': 1000} for i in range(60)]})

async def open_page(browser, host, width=1400, height=900, font=16, dark=False):
    context = await browser.new_context(viewport={'width': width, 'height': height}, color_scheme='dark' if dark else 'light')
    context.set_default_timeout(8000)
    await context.expose_binding('__host', host.call)
    await context.add_init_script('window.sovra = Object.freeze({readState:()=>window.__host("read",[]),saveState:(value,revision)=>window.__host("save",[value,revision]),callTool:(name,args)=>window.__host("tool",[name,args])});')
    async def serve(route):
        path = route.request.url.removeprefix(ORIGIN)
        assert route.request.url.startswith(ORIGIN) and path in ['index.html', 'app.js', 'styles.css'], route.request.url
        await route.fulfill(body=(ROOT/'workspace'/path).read_bytes(), content_type={'.html':'text/html','.js':'text/javascript','.css':'text/css'}[Path(path).suffix])
    await context.route('**/*', serve)
    page = await context.new_page()
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    await page.goto(ORIGIN+'index.html')
    await page.evaluate('(font)=>document.documentElement.style.fontSize=font+"px"', font)
    await expect(page.locator('#status')).to_have_text('Saved on your computer.')
    return context, page, errors

async def saved(page):
    await expect(page.locator('#status')).to_have_text('Saved on your computer.')

async def panel(page, name):
    button = page.locator('.market-tabs').get_by_role('button', name=name, exact=True)
    if await button.is_visible(): await button.click()

async def journey(browser):
    host = Host()
    context, page, errors = await open_page(browser, host)
    try:
        await expect(page.locator('#chart .rate-line')).to_have_count(1)
        await expect(page.locator('#chart .candle')).to_have_count(0)
        await expect(page.get_by_label('Volume', exact=True)).to_be_disabled()
        await page.locator('#chart').focus()
        await page.locator('#chart').press('Home')
        inspected = await page.locator('#candle-detail').inner_text()
        assert inspected.startswith('2026-01-01'), 'the regression must inspect an earlier point'
        for width, height in [(350, 750), (890, 626), (626, 890), (350, 750), (1400, 900)]:
            await page.set_viewport_size({'width': width, 'height': height})
            await page.evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
            await expect(page.locator('#candle-detail')).to_have_text(inspected)
        await page.locator('#chart').press('End')
        await page.get_by_role('button', name='Add to watchlist').click()
        await page.get_by_label('My notes', exact=True).fill('Keep this across devices')
        await page.get_by_role('button', name='Save now', exact=True).click()
        await saved(page)
        assert host.value['watchlist'] == ['EUR/USD']
        await page.get_by_role('button', name='Mark selected price', exact=True).click()
        await saved(page)
        assert len(host.value['marks']) == 1
        await page.get_by_label('Units', exact=True).fill('2')
        await page.get_by_role('button', name='Review practice order', exact=True).click()
        await page.get_by_role('button', name='Cancel', exact=True).click()
        assert host.value['orders'] == []
        await page.get_by_role('button', name='Review practice order', exact=True).click()
        await page.get_by_role('button', name='Confirm practice order', exact=True).click()
        await expect(page.locator('#order-status')).to_have_text('Practice order saved. No real order was placed.')
        assert len(host.value['orders']) == 1
        await page.get_by_role('combobox', name=re.compile('^Action')).select_option('sell')
        await page.get_by_label('Units', exact=True).fill('3')
        await page.get_by_role('button', name='Review practice order', exact=True).click()
        await expect(page.locator('#order-status')).to_contain_text('You hold 2')
        assert len(host.value['orders']) == 1
        await page.get_by_text('Import Yahoo stock history', exact=True).click()
        await page.get_by_label('Stock symbol', exact=True).fill('AAPL')
        await page.get_by_label('Yahoo CSV', exact=True).fill('fixture csv')
        host.fail_save = True
        await page.get_by_role('button', name='Import stock history', exact=True).click()
        await expect(page.locator('#import-status')).to_contain_text('has not been saved')
        await expect(page.get_by_label('Yahoo CSV', exact=True)).to_have_value('fixture csv')
        await expect(page.locator('#chart .candle')).to_have_count(60)
        await page.get_by_role('button', name='Save now', exact=True).click()
        await saved(page)
        await page.get_by_role('combobox', name=re.compile('^Timeframe')).select_option('1mo')
        await saved(page)
        await expect(page.locator('#chart .candle')).to_have_count(32)
        await page.get_by_label('Stock symbol', exact=True).fill('MSFT')
        await page.get_by_role('button', name='Import stock history', exact=True).click()
        await page.get_by_role('button', name='Keep existing history', exact=True).click()
        assert host.value['imported']['symbol'] == 'AAPL'
        await page.get_by_role('combobox', name=re.compile('^Market')).select_option('EUR/USD')
        await expect(page.locator('#data-status')).to_contain_text('through')
        await saved(page)
        calls = len(host.calls)
        await page.get_by_role('combobox', name=re.compile('^Market')).select_option('AAPL')
        await page.get_by_role('combobox', name=re.compile('^Market')).select_option('EUR/USD')
        await saved(page)
        assert len(host.calls) == calls, 'fresh exact-range cache avoids repeat fetch'
        host.fail_data = True
        await page.get_by_role('button', name='Refresh prices', exact=True).click()
        await expect(page.locator('#data-status')).to_contain_text('Showing saved prices')
        await page.get_by_role('combobox', name=re.compile('^Timeframe')).select_option('1y')
        await expect(page.locator('#data-status')).to_contain_text('No prices are available')
        await expect(page.locator('#chart .rate-line')).to_have_count(0)
        assert not errors, errors
    finally:
        await context.close()
    host.fail_data = False
    context, page, errors = await open_page(browser, host, width=390, height=844)
    try:
        await panel(page, 'Watchlist & notes')
        await expect(page.get_by_label('My notes', exact=True)).to_have_value('Keep this across devices')
        await panel(page, 'Practice')
        await expect(page.locator('#orders tr')).to_have_count(1)
        assert not errors, errors
    finally:
        await context.close()

async def import_history(page, symbol, currency='USD'):
    if not await page.get_by_label('Stock symbol', exact=True).is_visible():
        await page.get_by_text('Import Yahoo stock history', exact=True).click()
    await page.get_by_label('Stock symbol', exact=True).fill(symbol)
    await page.get_by_label('Currency', exact=True).fill(currency)
    await page.get_by_label('Yahoo CSV', exact=True).fill('fixture csv')
    await page.get_by_role('button', name='Import stock history', exact=True).click()
    confirm = page.get_by_role('button', name='Replace imported history', exact=True)
    if await confirm.is_visible(): await confirm.click()
    await expect(page.locator('#import-status')).to_contain_text('History imported and saved.')

async def provider_boundary_regressions(browser):
    host = Host()
    host.import_price = 1000001
    context, page, errors = await open_page(browser, host)
    try:
        await import_history(page, 'HIGH', 'EUR')
        await expect(page.locator('#chart .candle')).to_have_count(60)
        await expect(page.locator('#price')).to_have_text('1,000,061')
        await expect(page.locator('#order-status')).to_contain_text('Choose a USD market')
        await page.get_by_role('button', name='Mark selected price', exact=True).click()
        await saved(page)
        await page.get_by_role('combobox', name=re.compile('^Timeframe')).select_option('1mo')
        await saved(page)
        await expect(page.locator('#chart .candle')).to_have_count(32)
        await page.get_by_role('button', name='Reset chart', exact=True).click()
        await saved(page)
        assert host.value['range'] == '3mo', 'reset must persist even when imported history needs no fetch'
        await page.reload()
        await expect(page.get_by_role('combobox', name=re.compile('^Timeframe'))).to_have_value('3mo')
        await expect(page.locator('#chart .candle')).to_have_count(60)
        await expect(page.locator('#chart .price-mark')).to_have_count(1)
        await page.get_by_role('combobox', name=re.compile('^Market')).select_option('EUR/USD')
        await expect(page.get_by_role('button', name='Review practice order', exact=True)).to_be_enabled()
        await expect(page.locator('#order-status')).to_contain_text('Start with $100,000')
        await page.get_by_role('button', name='Review practice order', exact=True).click()
        await page.get_by_role('button', name='Confirm practice order', exact=True).click()
        await expect(page.locator('#order-status')).to_have_text('Practice order saved. No real order was placed.')
        await page.set_viewport_size({'width': 1500, 'height': 900})
        await expect(page.locator('#order-status')).to_have_text('Practice order saved. No real order was placed.')
        host.import_price = 10000000000
        await import_history(page, 'LARGE')
        await expect(page.locator('#chart .candle')).to_have_count(60)
        await expect(page.locator('#price')).to_have_text('10,000,000,060')
        await expect(page.get_by_role('button', name='Review practice order', exact=True)).to_be_disabled()
        await expect(page.locator('#order-status')).to_contain_text('outside the practice account')
        assert len(host.value['orders']) == 1, 'charting large prices must not relax sample-account arithmetic bounds'
        assert not errors, errors
    finally: await context.close()
    for width, font in [(320,16),(390,32)]:
        host = Host()
        context, page, errors = await open_page(browser, host, width=width, height=844, font=font)
        try:
            host.fail_data = True
            await page.get_by_role('combobox', name=re.compile('^Timeframe')).select_option('1mo')
            await expect(page.locator('#data-status')).to_contain_text('No prices are available')
            await expect(page.locator('#chart-description')).to_have_text('No prices loaded. Use Refresh prices to retry.')
            box = await page.locator('#chart').evaluate("""chart => {
                const bounds = chart.querySelector('[data-empty-chart]').getBBox(), viewport = chart.viewBox.baseVal;
                return {x:bounds.x,y:bounds.y,right:bounds.x+bounds.width,bottom:bounds.y+bounds.height,width:viewport.width,height:viewport.height};
            }""")
            assert 0 <= box['x'] <= box['right'] <= box['width'], (width,font,box)
            assert 0 <= box['y'] <= box['bottom'] <= box['height'], (width,font,box)
            calls = len(host.calls)
            await page.get_by_role('button', name='Reset chart', exact=True).click()
            await saved(page)
            assert host.value['range'] == '3mo', 'reset must persist on an exact-range cache hit'
            assert len(host.calls) == calls, 'reset should reuse the fresh three-month cache'
            await page.reload()
            await expect(page.get_by_role('combobox', name=re.compile('^Timeframe'))).to_have_value('3mo')
            await expect(page.locator('#chart .rate-line')).to_have_count(1)
            assert not errors, errors
        finally: await context.close()

async def responsive(browser):
    for width, height, font in [(320,568,16),(390,844,32),(640,420,32),(1024,768,16),(2560,1440,32)]:
        for dark in [False,True]:
            context, page, errors = await open_page(browser, Host(), width, height, font, dark)
            try:
                await page.get_by_role('button', name='Add to watchlist').click()
                await saved(page)
                for section in ['Chart','Watchlist & notes','Practice']:
                    await panel(page, section)
                    dimensions = await page.evaluate('({width:innerWidth,content:document.documentElement.scrollWidth})')
                    assert dimensions['content'] <= dimensions['width'], (width,font,section,dimensions)
                    if section == 'Watchlist & notes':
                        remove = page.get_by_role('button', name='Remove EUR/USD from watchlist', exact=True)
                        bounds = await remove.bounding_box()
                        assert bounds and bounds['width'] >= 2.75 * font and bounds['height'] >= 2.75 * font, (width,font,bounds)
                        # Exercise the expanded side edge, outside the icon but inside rounded corners.
                        await remove.click(position={'x':2,'y':bounds['height'] / 2})
                        await saved(page)
                        await expect(remove).to_have_count(0)
                        await expect(page.locator('#empty-watch')).to_be_visible()
                    if font == 16:
                        undersized = await page.locator('button').evaluate_all("""buttons => buttons.filter(button => button.getClientRects().length).map(button => ({id:button.id,width:button.getBoundingClientRect().width,height:button.getBoundingClientRect().height})).filter(button => button.width < 44 || button.height < 44)""")
                        assert not undersized, (width,section,undersized)
                assert not errors, errors
            finally: await context.close()

async def editing_continuity(browser):
    host = Host()
    context, page, errors = await open_page(browser, host, width=412, height=800)
    try:
        await panel(page, 'Watchlist & notes')
        notes = page.get_by_label('My notes', exact=True)
        await notes.fill('Keep this unfinished note and my place while rotating')
        await notes.evaluate('el => el.setSelectionRange(10, 20)')
        for width, height in [(915, 360), (669, 951), (951, 669), (412, 800)]:
            await page.set_viewport_size({'width': width, 'height': height})
            await page.evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
            await expect(notes).to_be_focused()
            await expect(notes).to_have_value('Keep this unfinished note and my place while rotating')
            position = await notes.evaluate('el => ({top: el.getBoundingClientRect().top, bottom: el.getBoundingClientRect().bottom, height: innerHeight, start: el.selectionStart, end: el.selectionEnd})')
            assert position['top'] >= 0 and position['bottom'] <= position['height'], (width, height, position)
            assert (position['start'], position['end']) == (10, 20), position
        assert not errors, errors
    finally: await context.close()

async def expanded_panel_continuity(browser):
    context, page, errors = await open_page(browser, Host(), width=951, height=669)
    try:
        notes = page.get_by_label('My notes', exact=True)
        await notes.fill('I started editing on the inner screen')
        await page.set_viewport_size({'width': 466, 'height': 678})
        await expect(notes).to_be_visible()
        await expect(notes).to_be_focused()
        await expect(notes).to_have_value('I started editing on the inner screen')
        await expect(page.get_by_role('button', name='Watchlist & notes', exact=True)).to_have_attribute('aria-pressed', 'true')
        await page.set_viewport_size({'width': 951, 'height': 669})
        units = page.get_by_label('Units', exact=True)
        await units.fill('7')
        await page.set_viewport_size({'width': 466, 'height': 678})
        await expect(units).to_be_visible()
        await expect(units).to_be_focused()
        await expect(units).to_have_value('7')
        await expect(page.get_by_role('button', name='Practice', exact=True)).to_have_attribute('aria-pressed', 'true')
        await page.set_viewport_size({'width': 951, 'height': 669})
        await page.locator('#chart').focus()
        await page.locator('#chart').press('Home')
        inspected = await page.locator('#candle-detail').inner_text()
        await page.set_viewport_size({'width': 466, 'height': 678})
        await expect(page.locator('#chart')).to_be_visible()
        await expect(page.locator('#candle-detail')).to_have_text(inspected)
        await expect(page.get_by_role('button', name='Chart', exact=True)).to_have_attribute('aria-pressed', 'true')
        assert not errors, errors
    finally: await context.close()

async def main():
    async with async_playwright() as p:
        browser = await p.chromium.launch(channel=os.getenv('PLAYWRIGHT_CHANNEL','chrome'), headless=True)
        try:
            await journey(browser)
            print('PASS: provider routing, truthful charts, watchlist/notes, practice cancellation/oversell, CSV save failure/replacement, cache errors and phone reopen')
            await provider_boundary_regressions(browser)
            print('PASS: reset persistence, bounded empty charts, provider price limits and practice-status recovery')
            await responsive(browser)
            print('PASS: all panels at phone/desktop widths, both themes, 200% text and touch targets')
            await editing_continuity(browser)
            print('PASS: focused notes remain visible with their text selection through rotation and folding')
            await expanded_panel_continuity(browser)
            print('PASS: closing the inner screen keeps the active notes, practice or chart panel')
        finally: await browser.close()

if __name__ == '__main__': asyncio.run(main())
