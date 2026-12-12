# Sovra Market

An installable Sovra plugin with a chart-first workspace: automatic daily currency
rates, Yahoo stock-history imports, a watchlist, notes and a practice account.
Open the same workspace from **Skills** on your computer or a paired native iOS or
Android app. Keep the computer running; it stores your work and runs the providers.
Resizing or rotating the workspace keeps the price point you are inspecting and
keeps the field you are editing visible, with its draft and text selection intact.
Closing a Duo's inner screen keeps the chart, notes or practice panel you were using.

Install **Markets and practice trading** from **Plugins**, review the combined
permissions, and choose **Open workspace**. Sovra installs the separate
[market-data plugin](https://github.com/Sovra-AI/sovra-market-data-plugin) and
[Yahoo Finance plugin](https://github.com/Sovra-AI/sovra-yahoo-finance-plugin)
automatically. No account or API key is needed for currencies.

The Skills card also has a working shortcut: use its **Try in chat** action to
insert the installed `/plugin-…-workspace` command. The shortcut and button open
the same sandbox with the same permissions.

Currency charts use Frankfurter's daily reference rates. They are **not live
trading quotes**. The plugin draws a line because that feed supplies no OHLC or
volume. A Yahoo CSV you are entitled to use supplies historical stock candles.
Imports accept up to 120 rows / 10 KB and keep one imported stock at a time;
replacement requires confirmation. Yahoo automatic access is not scraped or implied.

Practice orders use $100,000 of sample money, require review, and never reach a
broker. Large prices remain chartable; prices outside the practice account’s supported arithmetic range disable practice orders with a clear explanation. Notes, chart marks, watchlists, imported history and up to 50 practice
orders are saved together. Failed saves keep the draft visible. A second device's
newer save is protected; copy an unsaved draft before reopening after a conflict.

`workspace/` is the plugin UI. `sovra-workspace.json` pins its exact asset hashes.
`sovra-dependencies.json` pins provider versions and commits, declares their tools
and internet access, and is reviewed as one install. Browser code has no direct
network or account access. Host-mediated calls use `market.market_history` and
`yahoo.import_yahoo_csv`. Requires Sovra's workspace/dependency support.

The layout uses familiar chart, drawing-tools, watchlist and practice panels,
informed by [TradingView's interface guide](https://www.tradingview.com/support/solutions/43000746464-getting-started-with-supercharts/).
It is an independent Sovra plugin, not TradingView software or a broker integration.
Reference data and usage terms: [Frankfurter](https://frankfurter.dev/).

Run `python3 tests/check_package.py`, `node --check workspace/app.js`, and
`python3 tests/test_browser.py` with Playwright and Chrome installed. Browser tests
use fake host responses; provider repos test their actual WASM bundles. Native
sandbox and phone verification belongs to the host integration checks.
