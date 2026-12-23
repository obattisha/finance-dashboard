// A made-up person's finances, served through fake Plaid, Tiingo and AI endpoints.
// Used by the demo and the tests, so neither needs an API key or touches real data.
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const SRC = fileURLToPath(new URL("../src", import.meta.url));
const MODULES = readdirSync(SRC).sort((a, b) => (b === "worker.js") - (a === "worker.js"))
  .map(f => ({ type: f.endsWith(".html") ? "Text" : "ESModule", path: join(SRC, f), contents: readFileSync(join(SRC, f), "utf8") }));

const DAY = 864e5;
const iso = t => new Date(t).toISOString().slice(0, 10);
const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date());
const ago = n => iso(Date.parse(today + "T12:00:00Z") - n * DAY);
const rng = seed => () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

/* prices: [start, yearly drift, daily noise] */
const SYM = { spy: [560, .13, .009], qqq: [480, .17, .012], mags: [46, .22, .016], vti: [275, .13, .009], vxus: [62, .09, .008], aapl: [215, .15, .015], btcusd: [61000, .3, .024] };
const SEEDS = [87, 1236, 2334, 3007, 4070, 5127, 6181];
const series = {};
Object.entries(SYM).forEach(([s, [p0, mu, sd]], k) => {
  const r = rng(SEEDS[k]); let p = p0; series[s] = [];
  for (let n = 760; n >= 0; n--) {
    const d = ago(n), wd = new Date(d + "T12:00:00Z").getUTCDay();
    if (s !== "btcusd" && (wd === 0 || wd === 6)) continue;
    p *= 1 + mu / 252 + sd * (r() + r() + r() - 1.5) * 2; series[s].push([d, +p.toFixed(2)]);
  }
});
const last = s => series[s].at(-1)[1], prev = s => series[s].at(-2)[1];
const at = (s, d) => (series[s].filter(x => x[0] <= d).at(-1) || series[s][0])[1];

/* transactions; amount > 0 is money out, as Plaid reports it */
const txns = []; let id = 0;
const add = (account_id, date, name, amount, primary, detailed = primary) => {
  if (date <= today) txns.push({ transaction_id: "t" + ++id, account_id, date, name, merchant_name: null, amount: +amount.toFixed(2), personal_finance_category: { primary, detailed }, pending: false });
};
const r = rng(7), pick = l => l[Math.floor(r() * l.length)];
const SHOPS = [["Maple Street Market", 62, "FOOD_AND_DRINK", "FOOD_AND_DRINK_GROCERIES"], ["Blue Door Cafe", 9, "FOOD_AND_DRINK", "FOOD_AND_DRINK_COFFEE"], ["Noodle Garden", 27, "FOOD_AND_DRINK", "FOOD_AND_DRINK_RESTAURANT"],
  ["City Transit", 5, "TRANSPORTATION", "TRANSPORTATION_PUBLIC_TRANSIT"], ["Northside Climbing", 24, "ENTERTAINMENT", "ENTERTAINMENT_OTHER"], ["Corner Pharmacy", 18, "MEDICAL", "MEDICAL_PHARMACIES"], ["Fern and Co", 48, "GENERAL_MERCHANDISE", "GENERAL_MERCHANDISE_OTHER"]];
const invTx = [], shares = {}; let cardOwed = 0;
const buy = (account_id, sym, tick, date, dollars) => {
  if (date > today) return; const price = at(sym, date), quantity = +(dollars / price).toFixed(4);
  const h = (shares[account_id + "|" + tick] ||= { account_id, sym, tick, quantity: 0, cost: 0 }); h.quantity += quantity; h.cost += dollars;
  invTx.push({ investment_transaction_id: "i" + ++id, account_id, date, security_id: tick, type: "buy", subtype: "buy", quantity, amount: dollars, price, name: "Buy " + tick });
};
for (let n = 725; n >= 0; n--) {
  const d = ago(n), dom = +d.slice(8);
  if (dom === 1) add("chk", d, "Oakwood Apartments", 1950, "RENT_AND_UTILITIES", "RENT_AND_UTILITIES_RENT");
  if (dom === 15 || dom === 28) add("chk", d, "Acme Corp Payroll", -3150, "INCOME", "INCOME_WAGES");
  if (dom === 5) add("chk", d, "Bright Electric", 70 + r() * 40, "RENT_AND_UTILITIES", "RENT_AND_UTILITIES_GAS_AND_ELECTRICITY");
  if (dom === 27) add("sav", d, "Interest payment", -(55 + r() * 8), "INCOME", "INCOME_INTEREST_EARNED");
  if (dom === 9) { const s = 15.99; cardOwed += s; add("card", d, "Streamly", s, "ENTERTAINMENT", "ENTERTAINMENT_TV_AND_MOVIES"); }
  if (dom === 16) {
    add("chk", d, "Transfer to Brokerage", 1200, "TRANSFER_OUT", "TRANSFER_OUT_INVESTMENT_AND_RETIREMENT_FUNDS");
    if (d <= today) invTx.push({ investment_transaction_id: "i" + ++id, account_id: "brk", date: d, security_id: null, type: "transfer", subtype: "deposit", quantity: 0, amount: -1200, price: 0, name: "Deposit" });
    buy("brk", "vti", "VTI", d, 700); buy("brk", "vxus", "VXUS", d, 300); buy("brk", "aapl", "AAPL", d, 200);
  }
  if (dom === 20 && cardOwed > 0) { const s = +cardOwed.toFixed(2); cardOwed = 0; add("chk", d, "Card autopay", s, "LOAN_PAYMENTS", "LOAN_PAYMENTS_CREDIT_CARD_PAYMENT"); add("card", d, "Payment thank you", -s, "LOAN_PAYMENTS", "LOAN_PAYMENTS_CREDIT_CARD_PAYMENT"); }
  if (r() < .75) { const s = pick(SHOPS), a = +(s[1] * (.6 + r() * .9)).toFixed(2); cardOwed += a; add("card", d, s[0], a, s[2], s[3]); }
}
buy("ira", "vti", "VTI", ago(700), 14000); buy("ira", "btcusd", "BTC", ago(400), 2500);

const acct = (account_id, name, mask, type, subtype, current) => ({ account_id, name, official_name: name, mask, type, subtype, balances: { current, available: null } });
const BANK = [acct("chk", "Everyday Checking", "0001", "depository", "checking", 11840.22), acct("sav", "Rainy Day Savings", "0002", "depository", "savings", 18500), acct("card", "Rewards Card", "0003", "credit", "credit card", +cardOwed.toFixed(2))];
const holdVal = a => Object.values(shares).filter(h => h.account_id === a).reduce((s, h) => s + h.quantity * last(h.sym), 0);
const INV = [acct("brk", "Brokerage", "0004", "investment", "brokerage", +(holdVal("brk") + 640).toFixed(2)), acct("ira", "Roth IRA", "0005", "investment", "roth", +holdVal("ira").toFixed(2))];
const NAMES = { VTI: "Vanguard Total Stock Market ETF", VXUS: "Vanguard Total International Stock ETF", AAPL: "Apple Inc.", BTC: "Bitcoin" };
const securities = Object.keys(NAMES).map(t => ({ security_id: t, ticker_symbol: t, name: NAMES[t], type: t === "BTC" ? "cryptocurrency" : t === "AAPL" ? "equity" : "etf" }));

const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });
export const calls = [];
async function outside(req) {
  const u = new URL(req.url); calls.push(u.host + u.pathname);
  if (u.host.endsWith("plaid.com")) {
    const b = await req.json(), inv = b.access_token === "access-invest";
    switch (u.pathname) {
      case "/link/token/create": return json({ link_token: "link-fake" });
      case "/item/public_token/exchange": return json({ access_token: b.public_token.replace("public", "access"), item_id: b.public_token.replace("public", "item") });
      case "/accounts/get": return json({ accounts: inv ? INV : BANK });
      case "/transactions/sync": { const o = +(b.cursor || 0), page = txns.slice(o, o + b.count); return json({ accounts: BANK, added: page, modified: [], removed: [], next_cursor: String(o + page.length), has_more: o + page.length < txns.length }); }
      case "/transactions/recurring/get": return json({ inflow_streams: [], outflow_streams: [{ description: "Streamly", merchant_name: "Streamly", last_amount: { amount: 15.99 }, frequency: "MONTHLY", last_date: ago(14), is_active: true, status: "MATURE", personal_finance_category: { primary: "ENTERTAINMENT" } }] });
      case "/investments/holdings/get": return json({ accounts: INV, securities, holdings: Object.values(shares).map(h => ({ account_id: h.account_id, security_id: h.tick, quantity: h.quantity, cost_basis: h.cost, institution_price: last(h.sym), institution_value: h.quantity * last(h.sym), institution_price_as_of: today })) });
      case "/investments/transactions/get": { const l = invTx.filter(t => t.date >= b.start_date), o = b.options.offset; return json({ securities, total_investment_transactions: l.length, investment_transactions: l.slice(o, o + b.options.count) }); }
    }
  }
  if (u.host === "api.tiingo.com") {
    const T = (u.searchParams.get("tickers") || "").toLowerCase().split(",").filter(t => series[t]), from = u.searchParams.get("startDate") || "0";
    if (u.pathname === "/iex/") return json(T.map(t => ({ ticker: t.toUpperCase(), tngoLast: last(t), prevClose: prev(t), timestamp: new Date().toISOString() })));
    if (u.pathname === "/tiingo/crypto/top") return json(T.map(t => ({ ticker: t, topOfBookData: [{ lastPrice: last(t), lastSaleTimestamp: new Date().toISOString() }] })));
    if (u.pathname === "/tiingo/crypto/prices") return json(T.map(t => ({ ticker: t, priceData: series[t].filter(x => x[0] >= from).map(([date, close]) => ({ date, close })) })));
    const m = /^\/tiingo\/daily\/([^/]+)\/prices$/.exec(u.pathname);
    if (m && series[m[1]]) return json(series[m[1]].filter(x => x[0] >= from).map(([date, close]) => ({ date, close, adjClose: close, splitFactor: 1 })));
  }
  return json({ error_code: "NOT_FAKED", error_message: u.host + u.pathname }, 404);
}

const FAKE_AI = `import { WorkerEntrypoint } from "cloudflare:workers";
const C={"maple":"Groceries","blue door":"Restaurants & coffee","noodle":"Restaurants & coffee","transit":"Transportation","climbing":"Sports & fitness","pharmacy":"Health & medical","fern":"Shopping","streamly":"Subscriptions & software","electric":"Utilities & phone"};
export default class extends WorkerEntrypoint { async run(model, { messages }) {
  const out = []; for (const m of messages.at(-1).content.matchAll(/^(\\d+)\\. "([^"]+)"/gm)) { const k = Object.keys(C).find(k => m[2].toLowerCase().includes(k)); out.push({ id: +m[1], what: "example merchant", category: k ? C[k] : "Other", confidence: k ? 0.95 : 0.4 }); }
  return { response: JSON.stringify(out) };
} }`;

export const PASSWORD = "demo-password-123";
export function start({ port = 0, secrets = {} } = {}) {
  return new Miniflare(convertV4MiniflareOptions({
    port,
    workers: [{
      name: "app", modulesRoot: SRC, modules: MODULES,
      compatibilityDate: "2025-09-01", d1Databases: ["DB"], outboundService: outside, serviceBindings: { AI: "fake-ai" },
      bindings: { DASH_PASSWORD: PASSWORD, ENC_KEY: "demo-only-encryption-key-not-for-real-use", PLAID_CLIENT_ID: "fake", PLAID_SECRET: "fake", TIINGO_KEY: "fake", ...secrets },
    }, { name: "fake-ai", modules: true, compatibilityDate: "2025-09-01", script: FAKE_AI }],
  }));
}
// Signs in and returns a helper for calling the site.
export async function client(mf, password = PASSWORD) {
  const base = await mf.ready;
  const login = await mf.dispatchFetch(new URL("/login", base), { method: "POST", redirect: "manual", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ password }).toString() });
  const cookie = (login.headers.get("set-cookie") || "").split(";")[0];
  const call = (path, body) => mf.dispatchFetch(new URL(path, base), { redirect: "manual", method: body ? "POST" : "GET", headers: { cookie, "x-fs": "1", "content-type": "application/json" }, body: body && JSON.stringify(body) });
  return { login, call };
}
export async function linkEverything(call) {
  for (const [kind, institution] of [["bank", "Example Bank"], ["invest", "Example Brokerage"]]) {
    const res = await (await call("/api/plaid/exchange", { public_token: "public-" + kind, kind, institution })).json();
    if (!res.ok || res.error) throw new Error(JSON.stringify(res));
  }
  await (await call("/api/refresh/prices", {})).json();
  await (await call("/api/ai/label", {})).json();
}
