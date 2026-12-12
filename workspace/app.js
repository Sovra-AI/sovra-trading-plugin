"use strict";
const $ = id => document.getElementById(id);
const PAIRS = ["EUR/USD", "GBP/USD", "JPY/USD"], RANGES = ["1mo", "3mo", "6mo", "1y"];
const START = 100000 * 1000000, MAX_PRICE = 1e12;
const PRACTICE_HINT = "Start with $100,000 in sample money. Nothing is bought or sold for real.";
let practiceRestriction = "";
let state = { symbol: PAIRS[0], range: "3mo", notes: "", watchlist: [], marks: [], orders: [], average: false, volume: true, cache: null, imported: null };
let plot = { left: 12, right: 260, width: 320, height: 320 };
let revision = 0, ready = false, saving = Promise.resolve(), timer, request = 0, pending = null, selected = -1, data = null;
const money = value => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 2 }).format(value / 1000000);
const priceText = value => Number.isFinite(value) ? value.toLocaleString("en-US", { maximumFractionDigits: 6 }) : "—";
const dateText = time => new Date(time * 1000).toISOString().slice(0, 10);
const known = symbol => typeof symbol === "string" && (PAIRS.includes(symbol) || state.imported?.symbol === symbol);
function node(tag, text, attributes = {}) { const el = document.createElement(tag); el.textContent = text; for (const [key, value] of Object.entries(attributes)) el.setAttribute(key, value); return el; }
function svg(tag, attributes = {}, text) { const el = document.createElementNS("http://www.w3.org/2000/svg", tag); for (const [key, value] of Object.entries(attributes)) el.setAttribute(key, value); if (text !== undefined) el.textContent = text; return el; }
function dataset(value) {
  if (!value || typeof value.symbol !== "string" || !/^[A-Z0-9.^=/-]{1,20}$/.test(value.symbol) || !/^[A-Z]{3}$/.test(value.currency)) return null;
  const source = value.provider === "frankfurter" && value.status === "reference" ? "reference" : value.provider === "yahoo-finance" && value.status === "historical" ? "historical" : null;
  const rows = source === "reference" ? value.points : value.bars;
  if (!source || !Array.isArray(rows) || !rows.length || rows.length > (source === "reference" ? 366 : 120)) return null;
  let previous = 0;
  const points = [];
  for (const row of rows) {
    if (!Number.isSafeInteger(row.time) || row.time <= previous || row.time < 0 || row.time > 253402300799 || !Number.isFinite(row.close) || row.close <= 0 || row.close > MAX_PRICE) return null;
    const point = { time: row.time, close: row.close };
    if (source === "historical") {
      if (![row.open, row.high, row.low].every(value => Number.isFinite(value) && value > 0 && value <= MAX_PRICE) || row.high < Math.max(row.open, row.close) || row.low > Math.min(row.open, row.close) || !Number.isFinite(row.volume) || row.volume < 0) return null;
      Object.assign(point, { open: row.open, high: row.high, low: row.low, volume: row.volume });
    }
    points.push(point); previous = row.time;
  }
  return { provider: value.provider, status: source, symbol: value.symbol, currency: value.currency, source_date: dateText(points.at(-1).time), ...(source === "reference" ? { points } : { bars: points }) };
}
function points() {
  const rows = data?.points || data?.bars || [];
  if (data?.status !== "historical" || !rows.length) return rows;
  const days = { "1mo": 31, "3mo": 93, "6mo": 186, "1y": 366 }[state.range];
  return rows.filter(row => row.time >= rows.at(-1).time - days * 86400);
}
function portfolio(orders = state.orders) {
  let cash = START; const holdings = {};
  for (const order of orders) { const direction = order.side === "buy" ? 1 : -1; cash -= direction * order.quantity * order.price; holdings[order.symbol] = (holdings[order.symbol] || 0) + direction * order.quantity; }
  return { cash, holdings };
}
function cleanOrders(input) {
  if (!Array.isArray(input)) return [];
  const result = [];
  for (const order of input.slice(0, 50)) {
    if (!order || typeof order.symbol !== "string" || !/^[A-Z0-9.^=/-]{1,20}$/.test(order.symbol) || !["buy", "sell"].includes(order.side) || !Number.isSafeInteger(order.quantity) || order.quantity < 1 || order.quantity > 10000 || !Number.isSafeInteger(order.price) || order.price < 1 || !Number.isSafeInteger(order.price * order.quantity)) continue;
    const account = portfolio(result);
    if ((order.side === "buy" && order.price * order.quantity > account.cash) || (order.side === "sell" && order.quantity > (account.holdings[order.symbol] || 0))) continue;
    result.push({ symbol: order.symbol, side: order.side, quantity: order.quantity, price: order.price });
  }
  return result;
}
function save() {
  if (!ready) return Promise.resolve(false);
  state.notes = $("notes").value;
  const snapshot = structuredClone(state);
  saving = saving.catch(() => false).then(async () => {
    $("status").textContent = "Saving…";
    try { const result = await sovra.saveState(snapshot, revision); revision = result.revision; $("status").textContent = "Saved on your computer."; $("error").textContent = ""; return true; }
    catch (error) { $("status").textContent = "Changes are still on screen."; $("error").textContent = `${error.message} Your draft is kept here. Save again to retry; if another device changed it, copy your notes before reopening.`; return false; }
  });
  return saving;
}
function inspect(index) {
  const series = points(); if (!series.length) return;
  selected = Math.max(0, Math.min(series.length - 1, index)); const point = series[selected];
  $("candle-detail").textContent = `${dateText(point.time)} · ${point.open === undefined ? "Reference rate" : `Open ${priceText(point.open)} · High ${priceText(point.high)} · Low ${priceText(point.low)} · Close`} ${priceText(point.close)} ${data.currency}`;
  const marker = $("crosshair"); if (marker) { const at = plot.left + (selected + .5) * (plot.right - plot.left) / series.length; marker.setAttribute("x1", at); marker.setAttribute("x2", at); }
}
function renderChart() {
  const series = points(), chart = $("chart"); chart.replaceChildren(); $("prices").replaceChildren();
  $("chart-title").textContent = state.symbol; $("price").textContent = series.length ? priceText(series.at(-1).close) : "—";
  $("source-date").textContent = data ? `As of ${data.source_date}` : "";
  $("source-label").textContent = data?.status === "reference" ? "Exchange rates: Frankfurter (frankfurter.dev) · daily reference rates" : data ? "Your imported Yahoo history · does not update automatically" : "No prices loaded";
  $("volume").disabled = !ready || data?.status !== "historical";
  $("mark-price").disabled = !ready || !series.length || state.marks.length >= 20;
  $("undo-mark").disabled = !ready || !state.marks.some(mark => mark.symbol === state.symbol);
  $("price-change").textContent = ""; $("candle-detail").textContent = "";
  const font = parseFloat(getComputedStyle(document.documentElement).fontSize);
  const width = Math.max(220, chart.clientWidth), height = Math.max(font * 18, Math.min(font * 35, width * .55));
  plot = { left: 12, right: width - Math.min(width * .32, font * 5.5), width, height };
  chart.setAttribute("viewBox", `0 0 ${width} ${height}`); chart.style.height = `${height}px`;
  if (!series.length) {
    chart.append(svg("desc", { id: "chart-description" }, "No prices loaded. Use Refresh prices to retry."));
    const message = svg("text", { x: width / 2, y: height / 2, "text-anchor": "middle", class: "chart-label", "data-empty-chart": "true" });
    message.append(svg("tspan", { x: width / 2 }, "No prices loaded"), svg("tspan", { x: width / 2, dy: font * 1.5 }, "Refresh to retry"));
    chart.append(message); renderPractice(); return;
  }
  const previous = series.at(-2)?.close ?? series[0].close, change = (series.at(-1).close / previous - 1) * 100;
  $("price-change").textContent = `${change >= 0 ? "+" : ""}${change.toFixed(2)}%`; $("price-change").className = change >= 0 ? "positive" : "negative";
  const volume = data.status === "historical" && state.volume, bottom = height - (volume ? 85 : 45);
  const minimum = Math.min(...series.map(point => point.low ?? point.close)), maximum = Math.max(...series.map(point => point.high ?? point.close));
  const padding = Math.max((maximum - minimum) * .08, maximum * .001), low = minimum - padding, high = maximum + padding;
  const x = index => plot.left + (index + .5) * (plot.right - plot.left) / series.length, y = value => bottom - (value - low) / (high - low) * (bottom - 24);
  chart.append(svg("desc", { id: "chart-description" }, `${state.symbol}, ${series.length} daily observations. ${data.status === "reference" ? "Reference-rate line chart." : "Imported historical candles."} Arrow keys inspect values; the Price history table follows.`));
  for (let tick = 0; tick <= 4; tick++) { const value = low + (high - low) * tick / 4, at = y(value); chart.append(svg("line", { x1: plot.left, x2: plot.right, y1: at, y2: at, class: "chart-grid" }), svg("text", { x: plot.right + 8, y: at + 4, class: "chart-label" }, priceText(value))); }
  if (data.status === "reference") chart.append(svg("path", { class: "rate-line", d: series.map((point, index) => `${index ? "L" : "M"}${x(index)},${y(point.close)}`).join(" "), fill: "none", stroke: "var(--sovra-primary, Highlight)", "stroke-width": 2.5 }));
  else {
    const width = Math.max(2, (plot.right - plot.left) / series.length * .65), maxVolume = Math.max(1, ...series.map(point => point.volume));
    series.forEach((point, index) => { const color = point.close >= point.open ? "var(--sovra-positive, var(--sovra-chart-one, currentColor))" : "var(--sovra-negative, var(--sovra-chart-two, GrayText))"; const candle = svg("g", { class: "candle" }); candle.append(svg("line", { x1: x(index), x2: x(index), y1: y(point.high), y2: y(point.low), stroke: color }), svg("rect", { x: x(index) - width / 2, y: Math.min(y(point.open), y(point.close)), width, height: Math.max(1.5, Math.abs(y(point.open) - y(point.close))), fill: color })); chart.append(candle); if (volume) chart.append(svg("rect", { class: "volume-bar", x: x(index) - width / 2, y: height - 35 - point.volume / maxVolume * 48, width, height: point.volume / maxVolume * 48, fill: color, opacity: .5 })); });
  }
  if (state.average) { const averages = series.map((_, index) => { const group = series.slice(Math.max(0, index - 6), index + 1); return group.reduce((sum, point) => sum + point.close, 0) / group.length; }); chart.append(svg("path", { class: "moving-average", d: averages.map((value, index) => `${index ? "L" : "M"}${x(index)},${y(value)}`).join(" "), fill: "none", stroke: "var(--sovra-chart-two, GrayText)", "stroke-width": 2 })); }
  for (const mark of state.marks.filter(mark => mark.symbol === state.symbol)) if (mark.price >= low && mark.price <= high) chart.append(svg("line", { class: "price-mark", x1: plot.left, x2: plot.right, y1: y(mark.price), y2: y(mark.price) }));
  chart.append(svg("line", { id: "crosshair", x1: 0, x2: 0, y1: 20, y2: height - 30, class: "chart-crosshair" }), svg("text", { x: plot.left, y: height - 10, class: "chart-label" }, dateText(series[0].time)), svg("text", { x: plot.right, y: height - 10, "text-anchor": "end", class: "chart-label" }, dateText(series.at(-1).time)));
  for (const point of series.slice(-20)) { const row = node("tr", ""); for (const text of [dateText(point.time), ...[point.open, point.high, point.low, point.close].map(priceText)]) row.append(node("td", text)); $("prices").append(row); }
  inspect(selected < 0 ? series.length - 1 : selected); renderPractice();
}
function renderWatchlist() {
  const active = document.activeElement?.dataset.symbol;
  $("watchlist").replaceChildren(); $("empty-watch").hidden = state.watchlist.length > 0;
  for (const symbol of state.watchlist) { const li = node("li", ""), row = node("div", "", { class: "watch-row" }), open = node("button", symbol, { class: "watch-open" }), remove = node("button", "×", { class: "watch-remove", "aria-label": `Remove ${symbol} from watchlist` }); open.dataset.symbol = symbol; open.onclick = () => selectMarket(symbol); remove.onclick = () => { state.watchlist = state.watchlist.filter(item => item !== symbol); renderWatchlist(); save(); $("watch").focus(); }; row.append(open, remove); li.append(row); $("watchlist").append(li); }
  $("watch").disabled = !ready || state.watchlist.includes(state.symbol);
  if (active) [...$("watchlist").querySelectorAll("button")].find(button => button.dataset.symbol === active)?.focus();
}
async function refresh(force = false) {
  if (!ready) return;
  selected = -1;
  const generation = ++request, symbol = state.symbol, range = state.range; pending = null; closeReview();
  if (symbol === state.imported?.symbol) { $("refresh").disabled = false; data = state.imported; $("data-status").textContent = "Historical CSV import. Prices do not update automatically."; renderChart(); return; }
  data = state.cache?.symbol === symbol && state.cache.range === range ? state.cache : null;
  if (!force && data && Date.now() - data.fetched_at >= 0 && Date.now() - data.fetched_at < 300000) {
    $("refresh").disabled = false; $("data-status").textContent = `Saved daily reference rates through ${data.source_date}. Select Refresh prices to check again.`; renderChart(); return;
  } renderChart(); $("data-status").textContent = data ? "Showing saved prices while refreshing…" : "Loading daily currency rates…";
  $("refresh").disabled = true;
  try {
    const response = JSON.parse(await sovra.callTool("market.market_history", { symbol, range }));
    if (generation !== request) return;
    const next = dataset(response); if (!next || next.symbol !== symbol || next.status !== "reference") throw new Error(response.message || "The provider returned unusable price data.");
    data = next; state.cache = { ...next, range, fetched_at: Date.now() }; $("data-status").textContent = `Daily reference rates through ${next.source_date}. These are not live trading quotes.`; renderChart(); await save();
  } catch (error) { if (generation !== request) return; $("data-status").textContent = `${error.message} ${data ? `Showing saved prices from ${data.source_date}.` : "No prices are available yet."} Select Refresh prices to retry.`; }
  finally { if (generation === request) $("refresh").disabled = false; }
}
function selectMarket(symbol) { if (!ready || !known(symbol)) return; state.symbol = symbol; $("symbol").value = symbol; renderWatchlist(); save(); refresh(); }
function renderPractice() {
  const account = portfolio(), last = points().at(-1), price = last ? Math.round(last.close * 1000000) : 0;
  $("account").textContent = `Cash ${money(account.cash)} · ${(account.holdings[state.symbol] || 0)} units held`;
  $("order-quote").textContent = last ? `${state.symbol} · ${priceText(last.close)} ${data.currency} per unit · ${data.source_date}` : "Load prices to practise.";
  const supportedPrice = Number.isSafeInteger(price) && price > 0;
  $("review-order").disabled = !ready || !supportedPrice || data?.currency !== "USD" || state.orders.length >= 50;
  $("orders").replaceChildren(); $("empty-orders").hidden = state.orders.length > 0;
  for (const order of [...state.orders].reverse()) { const row = node("tr", ""); for (const text of [order.symbol, order.side === "buy" ? "Buy" : "Sell", order.quantity, priceText(order.price / 1000000), money(order.price * order.quantity)]) row.append(node("td", text)); $("orders").append(row); }
  const restriction = data && data.currency !== "USD" ? "This practice account uses USD. Choose a USD market to practise."
    : last && !supportedPrice ? "This price is outside the practice account’s supported range. You can still inspect the chart."
    : state.orders.length >= 50 ? "This practice account has reached its 50-order limit. Your history is kept." : "";
  if (restriction) $("order-status").textContent = restriction;
  else if (practiceRestriction && $("order-status").textContent === practiceRestriction) $("order-status").textContent = PRACTICE_HINT;
  practiceRestriction = restriction;
}
function closeReview() { pending = null; $("order-entry").hidden = false; $("order-review").hidden = true; }
$("review-order").onclick = () => {
  if ($("review-order").disabled) return;
  const quantity = Number($("order-quantity").value), side = $("order-side").value, account = portfolio(), price = Math.round(points().at(-1).close * 1000000);
  if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 10000 || !Number.isSafeInteger(price * quantity)) { $("order-status").textContent = "Choose a whole number of units, from 1 to 10,000."; return; }
  if (side === "buy" && price * quantity > account.cash) { $("order-status").textContent = "There isn’t enough sample money. Choose fewer units."; return; }
  if (side === "sell" && quantity > (account.holdings[state.symbol] || 0)) { $("order-status").textContent = `You hold ${account.holdings[state.symbol] || 0} units. Choose that number or fewer.`; return; }
  pending = { symbol: state.symbol, side, quantity, price };
  $("order-summary").textContent = `${side === "buy" ? "Buy" : "Sell"} ${quantity} ${state.symbol} at ${priceText(price / 1000000)} USD — ${money(price * quantity)} sample money. Price dated ${data.source_date}. No real order is placed.`;
  $("order-entry").hidden = true; $("order-review").hidden = false; $("confirm-order").focus();
};
$("confirm-order").onclick = async () => { if (!pending || !ready || state.orders.length >= 50) return; state.orders.push(pending); closeReview(); renderPractice(); $("order-status").textContent = "Practice order added; saving…"; $("review-order").focus(); const saved = await save(); $("order-status").textContent = saved ? "Practice order saved. No real order was placed." : "Practice order remains on screen. Use Save now to retry."; };
$("cancel-order").onclick = () => { closeReview(); $("review-order").focus(); };
$("order-quantity").onfocus = event => event.target.select();
let pendingImport = null;
function importValues() { return { symbol: $("import-symbol").value.trim().toUpperCase(), currency: $("import-currency").value.trim().toUpperCase(), csv: $("import-csv").value }; }
$("import").onclick = () => {
  const input = importValues(), { symbol, currency, csv } = input;
  if (!/^[A-Z0-9.^=-]{1,20}$/.test(symbol) || !/^[A-Z]{3}$/.test(currency) || new TextEncoder().encode(csv).length > 10000 || csv.trim().split(/\r?\n/).length > 121) { $("import-status").textContent = "Enter a stock symbol, three-letter currency, and a CSV of up to 120 rows / 10 KB."; return; }
  if (state.imported) {
    pendingImport = input; $("import-confirmation").hidden = false;
    $("import-warning").textContent = `Replace the imported ${state.imported.symbol} chart? Its price history will be replaced after saving. Notes and practice orders are kept.`;
    $("confirm-import").focus();
  } else applyImport(input);
};
$("cancel-import").onclick = () => { pendingImport = null; $("import-confirmation").hidden = true; $("import").focus(); };
$("confirm-import").onclick = () => { if (!pendingImport) return; const input = pendingImport; pendingImport = null; $("import-confirmation").hidden = true; applyImport(input); };
async function applyImport(input) {
  $("import").disabled = true; $("import-status").textContent = "Checking your CSV…";
  try {
    const result = JSON.parse(await sovra.callTool("yahoo.import_yahoo_csv", input)), imported = dataset(result);
    if (!imported || imported.status !== "historical" || imported.symbol !== input.symbol) throw new Error(result.message || "The CSV could not be read.");
    state.imported = imported; state.watchlist = state.watchlist.filter(known); state.symbol = input.symbol;
    updateSymbols(); renderWatchlist(); await refresh();
    const saved = await save();
    $("import-status").textContent = saved ? "History imported and saved. Your workspace keeps one imported stock at a time." : "Imported chart is on screen but has not been saved. Your pasted CSV is kept; use Save now to retry.";
    if (saved && $("import-csv").value === input.csv) $("import-csv").value = "";
  } catch (error) { $("import-status").textContent = `${error.message} Your previous chart and pasted CSV are kept.`; }
  finally { $("import").disabled = !ready; }
}

function updateSymbols() { $("symbol").replaceChildren(...[...PAIRS, ...(state.imported ? [state.imported.symbol] : [])].map(symbol => node("option", symbol, { value: symbol }))); $("symbol").value = state.symbol; }
$("symbol").onchange = event => selectMarket(event.target.value);
$("range").onchange = event => { state.range = event.target.value; save(); refresh(); };
$("refresh").onclick = () => refresh(true);
$("notes").oninput = () => { clearTimeout(timer); $("status").textContent = "Unsaved notes…"; timer = setTimeout(save, 600); };
$("save").onclick = () => { clearTimeout(timer); save(); };
$("watch").onclick = () => { if (!state.watchlist.includes(state.symbol)) state.watchlist.push(state.symbol); renderWatchlist(); save(); [...$("watchlist").querySelectorAll("button")].find(button => button.dataset.symbol === state.symbol)?.focus(); };
$("average").onchange = event => { state.average = event.target.checked; renderChart(); save(); };
$("volume").onchange = event => { state.volume = event.target.checked; renderChart(); save(); };
$("mark-price").onclick = () => { if (!points()[selected] || state.marks.length >= 20) return; state.marks.push({ symbol: state.symbol, price: points()[selected].close }); renderChart(); save(); };
$("undo-mark").onclick = () => { const index = state.marks.findLastIndex(mark => mark.symbol === state.symbol); if (index >= 0) state.marks.splice(index, 1); renderChart(); save(); };
$("chart-focus").onclick = () => $("chart").focus();
for (const [id, step] of [["zoom-in", -1], ["zoom-out", 1]]) $(id).onclick = () => { state.range = RANGES[Math.max(0, Math.min(3, RANGES.indexOf(state.range) + step))]; $("range").value = state.range; save(); refresh(); };
$("chart-reset").onclick = () => { state.range = "3mo"; $("range").value = state.range; save(); refresh(); };
$("chart").onpointermove = event => { const bounds = $("chart").getBoundingClientRect(); inspect(Math.floor(((event.clientX - bounds.left) / bounds.width * plot.width - plot.left) / (plot.right - plot.left) * points().length)); };
$("chart").onkeydown = event => { if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) { event.preventDefault(); inspect(event.key === "Home" ? 0 : event.key === "End" ? points().length - 1 : selected + (event.key === "ArrowLeft" ? -1 : 1)); } };
new ResizeObserver(() => { if (ready) renderChart(); }).observe($("chart").parentElement);
let editingFrame;
function keepEditingVisible() {
  cancelAnimationFrame(editingFrame);
  const editor = document.activeElement;
  if (!editor?.matches("textarea, input:not([type=checkbox])")) return;
  // Wait for the responsive panels and chart to settle without recreating the editor.
  editingFrame = requestAnimationFrame(() => {
    editingFrame = requestAnimationFrame(() => {
      if (document.activeElement === editor && editor.getClientRects().length) {
        editor.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
      }
    });
  });
}
window.addEventListener("resize", keepEditingVisible);
window.visualViewport?.addEventListener("resize", keepEditingVisible);
function showPanel(panel) {
  document.querySelector("main").dataset.panel = panel;
  for (const button of document.querySelectorAll(".market-tabs button")) button.setAttribute("aria-pressed", String(button.dataset.panel === panel));
}
for (const button of document.querySelectorAll(".market-tabs button")) button.onclick = () => showPanel(button.dataset.panel);
function rememberActivePanel(event) {
  const section = event.target.closest(".market-watchlist, .practice-panel, .market-chart, .drawing-tools");
  if (!section) return;
  // The wide layout shows every panel; folding must keep the one being used.
  showPanel(section.matches(".market-watchlist") ? "watchlist" : section.matches(".practice-panel") ? "practice" : "chart");
}
document.querySelector("main").addEventListener("focusin", rememberActivePanel);
document.querySelector("main").addEventListener("pointerdown", rememberActivePanel);
const controls = ["symbol", "range", "average", "volume", "zoom-in", "zoom-out", "chart-reset", "watch", "save", "notes", "mark-price", "undo-mark", "review-order", "refresh", "import"];
for (const id of controls) $(id).disabled = true;
(async () => {
  try {
    const saved = await sovra.readState(), value = saved.value; revision = saved.revision;
    state.imported = dataset(value.imported); state.cache = dataset(value.cache);
    if (state.cache && PAIRS.includes(state.cache.symbol) && RANGES.includes(value.cache.range)) {
      state.cache.range = value.cache.range; state.cache.fetched_at = Number.isSafeInteger(value.cache.fetched_at) ? value.cache.fetched_at : 0;
    } else state.cache = null;
    state.symbol = known(value.symbol) ? value.symbol : PAIRS[0]; state.range = RANGES.includes(value.range) ? value.range : "3mo";
    state.notes = typeof value.notes === "string" ? value.notes.slice(0, 4000) : "";
    state.watchlist = Array.isArray(value.watchlist) ? [...new Set(value.watchlist.filter(known))].slice(0, 4) : [];
    state.average = value.average === true; state.volume = value.volume !== false; state.orders = cleanOrders(value.orders);
    state.marks = Array.isArray(value.marks) ? value.marks.filter(mark => mark && known(mark.symbol) && Number.isFinite(mark.price) && mark.price > 0 && mark.price <= MAX_PRICE).slice(0, 20).map(mark => ({ symbol: mark.symbol, price: mark.price })) : [];
    ready = true; for (const id of controls) $(id).disabled = false;
    $("notes").value = state.notes; $("range").value = state.range; $("average").checked = state.average; $("volume").checked = state.volume;
    updateSymbols(); renderWatchlist(); $("status").textContent = "Ready"; await refresh();
  } catch (error) { $("error").textContent = error.message; $("status").textContent = "Saved work has not been changed. Reopen the workspace to retry."; }
})();
