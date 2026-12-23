import APP from "./app.html";
import LOGIN from "./login.html";
import LINK from "./link.html";
import { SCHEMA } from "./schema.js";

const ET = "America/New_York";
// How far back prices, trades and spending go. Plaid shares at most 24 months, plus a little slack.
const historyStart = () => addDays(etDate(), -760);
const BENCH = [["SPY", "S&P 500"], ["QQQ", "Nasdaq 100"], ["MAGS", "Magnificent 7"]];
const enc = new TextEncoder();

export default {
  async fetch(req, env, ctx) {
    try {
      const missing = missingSettings(env);
      if (missing.length) return setupPage(missing);
      await ensureSchema(env);
      return await route(req, env, ctx);
    }
    catch (e) { console.error(e); return json({ error: String(e.message || e) }, 500); }
  },
  async scheduled(ev, env, ctx) {
    if (missingSettings(env).length) return;
    ctx.waitUntil(ensureSchema(env).then(() => runUpdate(env)).catch(e => console.error("update failed", e)));
  },
};

/* ---------------- first run ----------------
   The site refuses to serve anything until it has a real password and encryption key,
   and creates its own database tables, so there is no migration step. */
function missingSettings(env) {
  const out = [];
  if (!env.DB) out.push("DB (the D1 database binding)");
  if (String(env.DASH_PASSWORD || "").length < 12) out.push("DASH_PASSWORD (at least 12 characters)");
  if (String(env.ENC_KEY || "").length < 32) out.push("ENC_KEY (at least 32 random characters)");
  return out;
}
function setupPage(missing) {
  return new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Finish setup</title>
<body style="font:16px/1.5 system-ui,sans-serif;max-width:560px;margin:48px auto;padding:0 16px"><h1 style="font-size:20px">Almost there</h1>
<p>These settings are missing or too short:</p><ul>${missing.map(m => `<li><code>${m}</code></li>`).join("")}</ul>
<p>In the Cloudflare dashboard, open this Worker, then Settings, then Variables and Secrets. Add each one as a Secret, deploy, and reload this page.</p></body>`,
    { status: 503, headers: { "content-type": "text/html; charset=utf-8", ...SEC_HEADERS } });
}
let schemaReady = null;
function ensureSchema(env) {
  return schemaReady ||= env.DB.batch(SCHEMA.map(s => env.DB.prepare(s))).catch(e => { schemaReady = null; throw e; });
}

/* ---------------- routing ---------------- */
async function route(req, env, ctx) {
  const url = new URL(req.url);
  const p = url.pathname;
  if (p === "/login" && req.method === "GET") return html(LOGIN);
  if (p === "/login" && req.method === "POST") return login(req, env);
  if (p === "/logout") return new Response(null, { status: 302, headers: { location: "/login", "set-cookie": "fs=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict" } });
  if (p === "/robots.txt") return new Response("User-agent: *\nDisallow: /\n");

  if (!(await checkSession(req, env))) {
    if (p.startsWith("/api/")) return json({ error: "unauthorized" }, 401);
    return new Response(null, { status: 302, headers: { location: "/login" } });
  }
  if (req.method === "POST" && req.headers.get("x-fs") !== "1") return json({ error: "bad request" }, 400);

  if (p === "/" ) return html(APP);
  if (p === "/link") return html(LINK, true);
  if (p === "/api/data") {
    let d = await kvGet(env, "dash");
    if (!d || url.searchParams.has("fresh")) d = await buildDash(env);
    return json(d);
  }
  // "Update everything": the page calls one request per Plaid login, then one for prices,
  // so each stays within the free plan's per-request limits.
  if (p === "/api/ai/label" && req.method === "POST") {
    const log = await labelMerchants(env, { batches: 8, lookups: 6 });
    await kvSet(env, "label_at", String(Date.now()), true);
    await buildDash(env);
    return json({ ok: true, log });
  }
  if (p === "/api/refresh/dedupe" && req.method === "POST") return json({ merged: await dedupeItems(env) });
  if (p === "/api/refresh/item" && req.method === "POST") {
    const { item_id } = await req.json();
    const it = await env.DB.prepare("SELECT * FROM items WHERE item_id=?").bind(item_id).first();
    if (!it) return json({ error: "unknown item" }, 404);
    try { const notes = await syncItem(env, it); return json({ ok: true, institution: it.institution, notes }); }
    catch (e) { return json({ ok: false, institution: it.institution, error: String(e.message) }); }
  }
  if (p === "/api/refresh/prices" && req.method === "POST") {
    const res = await runUpdate(env, { force: true, skipPlaid: true });
    return json({ ok: true, log: res.log });
  }
  if (p === "/api/refresh" && req.method === "POST") {
    const res = await runUpdate(env, { force: true });
    return json({ ok: true, log: res.log });
  }
  if (p === "/api/plaid/link-token" && req.method === "POST") return plaidLinkToken(req, env);
  if (p === "/api/plaid/exchange" && req.method === "POST") return plaidExchange(req, env, ctx);
  if (p === "/api/manual" && req.method === "POST") return saveManual(req, env);
  if (p === "/api/budgets" && req.method === "POST") return saveSettings(req, env, "budgets");
  if (p === "/api/catmap" && req.method === "POST") return saveSettings(req, env, "catmap");
  if (p === "/api/txmap" && req.method === "POST") return saveSettings(req, env, "txmap");
  if (p === "/api/payback" && req.method === "POST") return saveSettings(req, env, "paybacks");
  if (p === "/api/import" && req.method === "POST") return importCsv(req, env);
  return new Response("Not found", { status: 404 });
}

const SEC_HEADERS = {
  "x-frame-options": "DENY", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer",
  "x-robots-tag": "noindex, nofollow", "cache-control": "no-store",
  "strict-transport-security": "max-age=31536000",
};
function html(body, plaid = false) {
  const csp = plaid
    ? "default-src 'self'; script-src 'self' 'unsafe-inline' https://cdn.plaid.com; frame-src https://cdn.plaid.com https://*.plaid.com; connect-src 'self' https://*.plaid.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: https://*.plaid.com"
    : "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'";
  return new Response(body, { headers: { "content-type": "text/html; charset=utf-8", "content-security-policy": csp, ...SEC_HEADERS } });
}
function json(o, status = 200) {
  return new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json", ...SEC_HEADERS } });
}

/* ---------------- auth ---------------- */
const b64u = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
async function hmac(key, msg) {
  const k = await crypto.subtle.importKey("raw", enc.encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64u(await crypto.subtle.sign("HMAC", k, enc.encode(msg)));
}
function eq(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i); return r === 0;
}
function cookie(req, name) {
  const c = req.headers.get("cookie") || "";
  const m = c.split(/;\s*/).find(x => x.startsWith(name + "="));
  return m ? m.slice(name.length + 1) : null;
}
// SESSION_SECRET is optional: without it, the signing key is derived from ENC_KEY.
// The password is part of the key, so changing it signs out every device.
const sessionKey = env => hmac(env.SESSION_SECRET || env.ENC_KEY, "session:" + env.DASH_PASSWORD);
async function checkSession(req, env) {
  const c = cookie(req, "fs"); if (!c) return false;
  const [v, exp, sig] = c.split(".");
  if (v !== "v1" || !(+exp > Date.now())) return false;
  return eq(sig, await hmac(await sessionKey(env), `v1.${exp}`));
}
async function login(req, env) {
  const fail = JSON.parse((await kvGet(env, "login_fail", true)) || '{"n":0,"t":0}');
  if (fail.n >= 8 && Date.now() - fail.t < 15 * 60e3) return html(LOGIN.replace("<!--MSG-->", "Too many attempts. Try again in 15 minutes."));
  const form = await req.formData();
  const pw = String(form.get("password") || "");
  const key = await sessionKey(env);
  const ok = eq(await hmac(key, "pw:" + pw), await hmac(key, "pw:" + env.DASH_PASSWORD));
  if (!ok) {
    const n = Date.now() - fail.t < 15 * 60e3 ? fail.n + 1 : 1;
    await kvSet(env, "login_fail", JSON.stringify({ n, t: Date.now() }), true);
    return html(LOGIN.replace("<!--MSG-->", "Wrong password."));
  }
  await kvSet(env, "login_fail", JSON.stringify({ n: 0, t: 0 }), true);
  const exp = Date.now() + 30 * 864e5;
  const tok = `v1.${exp}.${await hmac(key, `v1.${exp}`)}`;
  return new Response(null, { status: 302, headers: { location: "/", "set-cookie": `fs=${tok}; Path=/; Max-Age=${30 * 86400}; HttpOnly; Secure; SameSite=Strict` } });
}

/* ---------------- storage helpers ---------------- */
async function kvGet(env, k, raw = false) {
  const r = await env.DB.prepare("SELECT v FROM kv WHERE k=?").bind(k).first();
  if (!r) return null; return raw ? r.v : JSON.parse(r.v);
}
async function kvSet(env, k, v, raw = false) {
  await env.DB.prepare("INSERT INTO kv(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v").bind(k, raw ? v : JSON.stringify(v)).run();
}
async function aesKey(env) {
  // Any long random string works: it's hashed down to a 256-bit AES key.
  const raw = await crypto.subtle.digest("SHA-256", enc.encode(env.ENC_KEY));
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}
const b64 = buf => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
async function encrypt(env, txt) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await aesKey(env), enc.encode(txt));
  return b64(iv) + "." + b64(ct);
}
async function decrypt(env, s) {
  const [iv, ct] = s.split(".");
  return new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(iv) }, await aesKey(env), unb64(ct)));
}
const etDate = (d = new Date()) => new Intl.DateTimeFormat("en-CA", { timeZone: ET }).format(d);
const addDays = (ds, n) => { const d = new Date(ds + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

/* ---------------- Plaid ---------------- */
const plaidOn = env => !!(env.PLAID_CLIENT_ID && env.PLAID_SECRET);
async function plaid(env, path, body) {
  const r = await fetch(`https://${env.PLAID_ENV || "production"}.plaid.com${path}`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ client_id: env.PLAID_CLIENT_ID, secret: env.PLAID_SECRET, ...body }),
  });
  const j = await r.json();
  if (!r.ok) { const e = new Error(`${j.error_code || r.status}: ${j.error_message || "Plaid error"}`); e.code = j.error_code; throw e; }
  return j;
}
async function plaidLinkToken(req, env) {
  if (!plaidOn(env)) return json({ error: "Plaid keys are not set yet." }, 400);
  let { kind, item_id, consent, relink } = await req.json();
  const body = { client_name: "Finances", user: { client_user_id: "owner" }, country_codes: String(env.PLAID_COUNTRY_CODES || "US").split(",").map(s => s.trim()), language: "en" };
  if (relink) {
    // Fresh link to the same institution asking for the longest history Plaid allows (24 months).
    const it = await env.DB.prepare("SELECT kind FROM items WHERE item_id=?").bind(relink).first();
    if (!it) return json({ error: "unknown item" }, 404);
    const dep = await env.DB.prepare("SELECT COUNT(*) n FROM accounts WHERE item_id=? AND type='depository'").bind(relink).first();
    kind = it.kind === "invest" ? (dep.n ? "both" : "invest") : "bank";
  }
  if (item_id && !relink) {
    const it = await env.DB.prepare("SELECT token FROM items WHERE item_id=?").bind(item_id).first();
    if (!it) return json({ error: "unknown item" }, 404);
    body.access_token = await decrypt(env, it.token);
    if (consent) body.additional_consented_products = ["transactions"];
  } else if (kind === "both") {
    body.products = ["investments", "transactions"]; body.transactions = { days_requested: 730 };
  } else if (kind === "invest") {
    body.products = ["investments"];
    body.additional_consented_products = ["transactions"];
  } else {
    body.products = ["transactions"]; body.transactions = { days_requested: 730 };
  }
  const r = await plaid(env, "/link/token/create", body);
  return json({ link_token: r.link_token, kind });
}
async function plaidExchange(req, env, ctx) {
  const { public_token, kind, institution, item_id, replace_item_id } = await req.json();
  if (item_id) { // update mode: credentials fixed, token unchanged
    await env.DB.prepare("UPDATE items SET error=NULL WHERE item_id=?").bind(item_id).run();
    const it = await env.DB.prepare("SELECT * FROM items WHERE item_id=?").bind(item_id).first();
    await syncItem(env, it).catch(e => null);
    await buildDash(env);
    return json({ ok: true });
  }
  const r = await plaid(env, "/item/public_token/exchange", { public_token });
  const now = new Date().toISOString();
  await env.DB.prepare("INSERT OR REPLACE INTO items(item_id,kind,institution,token,cursor,updated,error,created,tx_days) VALUES(?,?,?,?,NULL,NULL,NULL,?,?)")
    .bind(r.item_id, kind === "invest" || kind === "both" ? "invest" : "bank", institution || "Institution", await encrypt(env, r.access_token), now, kind === "invest" ? 90 : 730).run();
  const it = await env.DB.prepare("SELECT * FROM items WHERE item_id=?").bind(r.item_id).first();
  let err = null;
  try { await syncItem(env, it); } catch (e) { err = String(e.message); }
  if (replace_item_id && replace_item_id !== r.item_id) await replaceItem(env, replace_item_id, r.item_id);
  await dedupeItems(env);
  await updatePrices(env, { backfillLimit: 15 }).catch(() => null);
  await buildDash(env);
  return json({ ok: true, error: err });
}

// After relinking an institution: move anything Plaid can't re-supply (positions it doesn't report)
// onto the new accounts with the same last 4 digits, then drop the old connection and its rows.
async function replaceItem(env, oldId, newId) {
  const DB = env.DB;
  const olds = (await DB.prepare("SELECT id,mask,meta FROM accounts WHERE item_id=?").bind(oldId).all()).results;
  const news = (await DB.prepare("SELECT id,mask FROM accounts WHERE item_id=?").bind(newId).all()).results;
  const st = [];
  for (const o of olds) {
    const n = news.find(x => x.mask && x.mask === o.mask);
    if (n) {
      const has = await DB.prepare("SELECT COUNT(*) c FROM holdings WHERE account_id=? AND ticker<>'CASH'").bind(n.id).first();
      if (!has.c) {
        st.push(DB.prepare("DELETE FROM holdings WHERE account_id=?").bind(n.id));
        st.push(DB.prepare("UPDATE holdings SET account_id=? WHERE account_id=?").bind(n.id, o.id));
        if (o.meta) st.push(DB.prepare("UPDATE accounts SET meta=? WHERE id=?").bind(o.meta, n.id));
      }
    }
    st.push(DB.prepare("DELETE FROM holdings WHERE account_id=?").bind(o.id));
    st.push(DB.prepare("DELETE FROM txns WHERE account_id=?").bind(o.id));
    st.push(DB.prepare("DELETE FROM inv_txns WHERE account_id=?").bind(o.id));
    st.push(DB.prepare("DELETE FROM accounts WHERE id=?").bind(o.id));
  }
  const old = await DB.prepare("SELECT token FROM items WHERE item_id=?").bind(oldId).first();
  if (old) { try { await plaid(env, "/item/remove", { access_token: await decrypt(env, old.token) }); } catch (e) { console.log("item/remove", e.message); } }
  st.push(DB.prepare("DELETE FROM items WHERE item_id=?").bind(oldId));
  st.push(DB.prepare("DELETE FROM kv WHERE k IN (?,?,?,?)").bind("recurring:" + oldId, "recurring_at:" + oldId, "invtx_at:" + oldId, "tx_consent:" + oldId));
  await DB.batch(st);
}

// Two connections to the same institution covering the same accounts (e.g. relinked twice):
// keep the newest one and fold the older one into it.
async function dedupeItems(env) {
  const items = (await env.DB.prepare("SELECT item_id, institution, created FROM items ORDER BY created DESC").all()).results;
  const masks = {};
  // accounts are identified by mask; wallets like PayPal have none, so fall back to type + name
  for (const r of (await env.DB.prepare("SELECT item_id, mask, type, name FROM accounts WHERE source='plaid'").all()).results)
    (masks[r.item_id] ||= new Set()).add(r.mask ? r.mask : "name:" + r.type + ":" + r.name);
  const done = [];
  for (let i = 0; i < items.length; i++) for (let j = i + 1; j < items.length; j++) {
    const a = items[i], b = items[j];
    if (a.institution !== b.institution || done.includes(a.item_id) || done.includes(b.item_id)) continue;
    const ma = masks[a.item_id] || new Set(), mb = masks[b.item_id] || new Set();
    if (!mb.size || ![...mb].every(m => ma.has(m))) continue;
    await replaceItem(env, b.item_id, a.item_id);   // b is older
    done.push(b.item_id);
  }
  return done.length;
}

// Accounts where Plaid gives a balance but no positions keep their last known positions. Apply every buy/sell
// since then (Plaid still reports the trades), and set cash to Plaid's balance minus what's left.
async function rollForwardStale(env, acctId, plaidBal) {
  const DB = env.DB;
  const hold = (await DB.prepare("SELECT ticker, qty, cost, inst_price, inst_asof FROM holdings WHERE account_id=? AND ticker<>'CASH'").bind(acctId).all()).results;
  if (!hold.length) return null;
  const since = hold.reduce((m, h) => (h.inst_asof && h.inst_asof > m ? h.inst_asof : m), "0000");
  const tr = (await DB.prepare("SELECT id, ticker, type, qty, amount, date FROM inv_txns WHERE account_id=? AND date>? AND ticker<>'CASH' AND type IN ('buy','sell','transfer')").bind(acctId, since).all()).results;
  const applied = (await kvGet(env, "rolled:" + acctId)) || [];
  const done = new Set(applied), q = Object.fromEntries(hold.map(h => [h.ticker, h])), changed = [];
  for (const t of tr) {
    if (done.has(t.id)) continue;
    const h = q[t.ticker] ||= { ticker: t.ticker, qty: 0, cost: null, inst_price: t.qty ? Math.abs(t.amount / t.qty) : null };
    const before = h.qty; h.qty = Math.max(0, h.qty + t.qty);
    if (h.cost != null && before > 0) h.cost = h.cost * (h.qty / before);   // sells reduce cost basis proportionally
    if (t.type === "buy" && t.amount > 0) h.cost = (h.cost || 0) + t.amount;
    done.add(t.id); changed.push(`${t.type} ${t.ticker}`);
  }
  if (!changed.length) return null;
  const px = {};
  for (const r of (await DB.prepare(`SELECT ticker, price FROM quotes WHERE ticker IN (${Object.keys(q).map(() => "?").join(",")})`).bind(...Object.keys(q)).all()).results) px[r.ticker] = r.price;
  const st = [DB.prepare("DELETE FROM holdings WHERE account_id=?").bind(acctId)];
  let val = 0;
  for (const h of Object.values(q)) {
    if (h.qty <= 1e-9) continue;
    val += h.qty * (px[h.ticker] ?? h.inst_price ?? 0);
    st.push(DB.prepare("INSERT INTO holdings(account_id,ticker,qty,cost,inst_price,inst_asof) VALUES(?,?,?,?,?,?)").bind(acctId, h.ticker, h.qty, h.cost, h.inst_price, etDate()));
  }
  const cash = plaidBal - val;
  if (cash > 0.5) st.push(DB.prepare("INSERT INTO holdings(account_id,ticker,qty,cost,inst_price,inst_asof) VALUES(?,?,?,NULL,1,?)").bind(acctId, "CASH", cash, etDate()));
  await DB.batch(st);
  await kvSet(env, "rolled:" + acctId, [...done].slice(-2000));
  return `rolled forward ${changed.length} trades (${[...new Set(changed)].join(", ")})`;
}

function grpFor(type, subtype) {
  if (type === "depository") return "Cash";
  if (type === "credit") return "Credit cards";
  if (type === "loan") return "Loans";
  if (type === "investment" || type === "brokerage") {
    if (/crypto/.test(subtype || "")) return "Crypto";
    if (/401|403|457|ira|roth|pension|retirement|sep|simple|keogh|tsp|hsa/i.test(subtype || "")) return "Retirement";
    return "Brokerage";
  }
  return "Other";
}
function normTicker(t) { return String(t || "").toUpperCase().replace(/\s+/g, ""); }
function tiingoSym(ticker, kind) {
  if (kind === "crypto") return ticker.toLowerCase().replace(/-?usd$/, "") + "usd";
  return ticker.toLowerCase().replace(/\./g, "-");
}

async function upsertAccount(env, a, item) {
  const grp = grpFor(a.type, a.subtype);
  let bal = a.balances.current ?? a.balances.available ?? 0;
  if (a.type === "credit" || a.type === "loan") bal = -Math.abs(bal);
  const now = new Date().toISOString();
  await env.DB.prepare(`INSERT INTO accounts(id,source,item_id,name,mask,grp,type,subtype,institution,balance,asof,note,meta) VALUES(?,?,?,?,?,?,?,?,?,?,?,NULL,NULL)
    ON CONFLICT(id) DO UPDATE SET name=excluded.name,mask=excluded.mask,grp=excluded.grp,type=excluded.type,subtype=excluded.subtype,institution=excluded.institution,balance=excluded.balance,asof=excluded.asof`)
    .bind(a.account_id, "plaid", item.item_id, cleanName(a.official_name || a.name), a.mask || "", grp, a.type, a.subtype || "", item.institution, bal, now).run();
}
const cleanName = s => String(s || "").replace(/[�®]+/g, "").replace(/\s*\.{3}\d{4}$/, "").replace(/\s+/g, " ").trim()
  .replace(/^([A-Z0-9 &'-]{6,})$/, m => m.toLowerCase().replace(/\b\w/g, c => c.toUpperCase()));

function secStmt(env, s, ticker, kind) {
  return env.DB.prepare("INSERT INTO securities(ticker,name,kind,tiingo,hist_at) VALUES(?,?,?,?,NULL) ON CONFLICT(ticker) DO UPDATE SET name=COALESCE(securities.name,excluded.name)")
    .bind(ticker, s.name || ticker, kind, kind === "other" ? null : tiingoSym(ticker, kind));
}
function secInfo(s, fallbackId) {
  if (s.is_cash_equivalent || s.type === "cash" || /^CUR:USD/.test(s.ticker_symbol || "")) return { ticker: "CASH", kind: "cash" };
  let ticker = normTicker(s.ticker_symbol) || ("ID:" + String(fallbackId).slice(0, 8));
  const kind = s.type === "cryptocurrency" ? "crypto" : s.type === "mutual fund" ? "fund" : (s.type === "equity" || s.type === "etf") ? "equity" : "other";
  if (kind === "crypto") ticker = ticker.replace(/^CUR:/, "");
  return { ticker, kind };
}

async function syncTransactions(env, item, token) {
  let cursor = item.cursor || null, more = true, accounts = null, guard = 0;
  while (more && guard++ < 40) {
    const r = await plaid(env, "/transactions/sync", { access_token: token, cursor: cursor || undefined, count: 500 });
    accounts = r.accounts || accounts;
    const st = [];
    for (const t of [...r.added, ...r.modified]) {
      const pf = t.personal_finance_category || {};
      st.push(env.DB.prepare("INSERT OR REPLACE INTO txns(id,account_id,date,name,merchant,amount,cat,detail,pending) VALUES(?,?,?,?,?,?,?,?,?)")
        .bind(t.transaction_id, t.account_id, t.date, t.name, t.merchant_name || null, t.amount, pf.primary || null, pf.detailed || null, t.pending ? 1 : 0));
    }
    for (const t of r.removed) st.push(env.DB.prepare("DELETE FROM txns WHERE id=?").bind(t.transaction_id));
    for (let i = 0; i < st.length; i += 400) await env.DB.batch(st.slice(i, i + 400));
    cursor = r.next_cursor; more = r.has_more;
  }
  await env.DB.prepare("UPDATE items SET cursor=? WHERE item_id=?").bind(cursor, item.item_id).run();
  const last = await kvGet(env, "recurring_at:" + item.item_id, true);
  if (!last || Date.now() - +last > 20 * 3600e3) {
    try {
      const rr = await plaid(env, "/transactions/recurring/get", { access_token: token });
      await kvSet(env, "recurring:" + item.item_id, { inflow: rr.inflow_streams, outflow: rr.outflow_streams });
      await kvSet(env, "recurring_at:" + item.item_id, String(Date.now()), true);
    } catch (e) { console.log("recurring unavailable", e.message); }
  }
  return accounts;
}

// Buys, sells and transfers for the last 24 months: used to rebuild past share counts for time-weighted returns.
async function syncInvestmentTxns(env, item, token) {
  const last = await kvGet(env, "invtx_at:" + item.item_id, true);
  if (last && Date.now() - +last < 12 * 3600e3) return;
  const today = etDate();
  const start = last ? addDays(today, -45) : addDays(today, -729);
  let offset = 0, total = 1, guard = 0;
  while (offset < total && guard++ < 30) {
    const r = await plaid(env, "/investments/transactions/get", { access_token: token, start_date: start, end_date: today, options: { count: 500, offset } });
    total = r.total_investment_transactions;
    const secs = Object.fromEntries(r.securities.map(s => [s.security_id, s]));
    const st = [], seen = new Set();
    for (const t of r.investment_transactions) {
      const s = secs[t.security_id] || {};
      let { ticker, kind } = t.security_id ? secInfo(s, t.security_id) : { ticker: "CASH", kind: "cash" };
      const cm = ticker === "CASH" && /^(buy|sell)\s+[\d.]+\s+([A-Z]{2,6})\s+for/i.exec(t.name || "");
      if (cm) { ticker = cm[2].toUpperCase(); kind = "crypto"; }
      if (ticker !== "CASH" && !seen.has(ticker)) { seen.add(ticker); st.push(secStmt(env, s, ticker, kind)); }
      st.push(env.DB.prepare("INSERT OR REPLACE INTO inv_txns(id,account_id,date,ticker,type,subtype,qty,amount,price,name) VALUES(?,?,?,?,?,?,?,?,?,?)")
        .bind(t.investment_transaction_id, t.account_id, t.date, ticker, t.type, t.subtype || "", t.quantity || 0, t.amount || 0, t.price || 0, (t.name || "").slice(0, 120)));
    }
    for (let i = 0; i < st.length; i += 400) await env.DB.batch(st.slice(i, i + 400));
    offset += r.investment_transactions.length;
    if (!r.investment_transactions.length) break;
  }
  if (offset > 0 || last) await kvSet(env, "invtx_at:" + item.item_id, String(Date.now()), true);
}

async function syncItem(env, item) {
  const token = await decrypt(env, item.token);
  const now = new Date().toISOString();
  const notes = [];
  try {
    if (item.kind === "invest") {
      const r = await plaid(env, "/investments/holdings/get", { access_token: token });
      const secs = Object.fromEntries(r.securities.map(s => [s.security_id, s]));
      const byAcct = {};
      for (const h of r.holdings) (byAcct[h.account_id] ||= []).push(h);
      const staleAccts = [];
      for (const a of r.accounts) {
        await upsertAccount(env, a, item);
        if (a.type !== "investment" && a.type !== "brokerage") {   // e.g. Schwab checking inside a brokerage login
          await env.DB.prepare("DELETE FROM holdings WHERE account_id=?").bind(a.account_id).run();
          continue;
        }
        const rows = {}, secSt = []; let instTotal = 0, hasCash = false, nSec = 0;
        for (const h of byAcct[a.account_id] || []) {
          const s = secs[h.security_id] || {};
          instTotal += h.institution_value || 0;
          const { ticker, kind } = secInfo(s, h.security_id);
          if (ticker === "CASH") hasCash = true; else { nSec++; secSt.push(secStmt(env, s, ticker, kind)); }
          const qty = ticker === "CASH" ? (h.institution_value || 0) : h.quantity;
          const row = rows[ticker] ||= { qty: 0, cost: null, px: h.institution_price, asof: h.institution_price_as_of || now.slice(0, 10) };
          row.qty += qty;
          if (h.cost_basis != null && ticker !== "CASH") row.cost = (row.cost || 0) + h.cost_basis;
        }
        if (secSt.length) await env.DB.batch(secSt);
        const bal = a.balances.current || 0;
        const existing = await env.DB.prepare("SELECT COUNT(*) n FROM holdings WHERE account_id=? AND ticker<>'CASH'").bind(a.account_id).first();
        if (nSec === 0 && bal > 1 && existing.n > 0) {
          staleAccts.push({ id: a.account_id, bal });
          // Plaid reports a balance but no positions (Fidelity BrokerageLink, workplace 401(k), Robinhood Crypto):
          // keep the last known positions instead of turning the account into cash.
          await env.DB.prepare("UPDATE accounts SET meta=? WHERE id=?").bind(JSON.stringify({ stalePositions: true, plaidBalance: bal }), a.account_id).run();
          notes.push(`${a.mask}: no positions from Plaid, kept last known`);
          continue;
        }
        if (!hasCash) {
          const cash = bal - instTotal;
          if (cash > 0.5) rows.CASH = { qty: cash, cost: null, px: 1, asof: now.slice(0, 10) };
        }
        const stmts = [env.DB.prepare("DELETE FROM holdings WHERE account_id=?").bind(a.account_id),
                       env.DB.prepare("UPDATE accounts SET meta=NULL WHERE id=?").bind(a.account_id)];
        for (const [t, v] of Object.entries(rows))
          stmts.push(env.DB.prepare("INSERT INTO holdings(account_id,ticker,qty,cost,inst_price,inst_asof) VALUES(?,?,?,?,?,?)").bind(a.account_id, t, v.qty, v.cost, t === "CASH" ? 1 : v.px, v.asof));
        await env.DB.batch(stmts);
      }
      try { await syncInvestmentTxns(env, item, token); } catch (e) { notes.push("investment history: " + e.message); }
      for (const sa of staleAccts) { try { const m = await rollForwardStale(env, sa.id, sa.bal); if (m) notes.push(m); } catch (e) { notes.push("roll-forward: " + e.message); } }
      // Brokerage logins that also hold a checking account (Schwab): pull its transactions too.
      if (r.accounts.some(a => a.type === "depository")) {
        try { await syncTransactions(env, item, token); await kvSet(env, "tx_consent:" + item.item_id, "ok", true); }
        catch (e) {
          await kvSet(env, "tx_consent:" + item.item_id, e.code || "error", true);
          notes.push("checking transactions: " + e.message);
        }
      }
    } else {
      const accounts = await syncTransactions(env, item, token)
        || (await plaid(env, "/accounts/get", { access_token: token })).accounts;
      for (const a of accounts) await upsertAccount(env, a, item);
    }
    await env.DB.prepare("UPDATE items SET updated=?, error=NULL WHERE item_id=?").bind(now, item.item_id).run();
    return notes;
  } catch (e) {
    await env.DB.prepare("UPDATE items SET error=? WHERE item_id=?").bind(String(e.message).slice(0, 300), item.item_id).run();
    throw e;
  }
}

/* ---------------- Tiingo prices ---------------- */
async function tiingo(env, path) {
  const r = await fetch(`https://api.tiingo.com${path}${path.includes("?") ? "&" : "?"}token=${encodeURIComponent(String(env.TIINGO_KEY||"").trim().replace(/^["']|["']$/g,""))}`, { headers: { "content-type": "application/json" } });
  if (!r.ok) throw new Error(`Tiingo ${r.status} ${path.split("?")[0]}`);
  return r.json();
}
async function heldSecurities(env, withTraded = false) {
  const r = await env.DB.prepare(`SELECT DISTINCT s.ticker,s.kind,s.tiingo,s.hist_at FROM securities s
    WHERE s.tiingo IS NOT NULL AND (s.ticker IN (SELECT ticker FROM holdings) OR s.ticker IN (${BENCH.map(() => "?").join(",")})
      ${withTraded ? "OR s.ticker IN (SELECT ticker FROM inv_txns)" : ""})
    ORDER BY (s.ticker IN (${BENCH.map(() => "?").join(",")})) DESC`).bind(...BENCH.map(b => b[0]), ...BENCH.map(b => b[0])).all();
  return r.results;
}
async function updatePrices(env, { backfillLimit = 6 } = {}) {
  const log = [];
  const secs = await heldSecurities(env);
  const today = etDate();
  const st = [];
  const putPrice = (t, d, c) => st.push(env.DB.prepare("INSERT OR REPLACE INTO prices(ticker,date,close) VALUES(?,?,?)").bind(t, d, c));
  const putQuote = (t, p, pc, asof) => st.push(env.DB.prepare("INSERT OR REPLACE INTO quotes(ticker,price,prev_close,asof) VALUES(?,?,?,?)").bind(t, p, pc, asof));

  // equities and ETFs: one batched IEX call
  const eqs = secs.filter(s => s.kind === "equity");
  for (let i = 0; i < eqs.length; i += 90) {
    const chunk = eqs.slice(i, i + 90);
    const map = Object.fromEntries(chunk.map(s => [s.tiingo.toUpperCase(), s.ticker]));
    try {
      const q = await tiingo(env, `/iex/?tickers=${chunk.map(s => s.tiingo).join(",")}`);
      for (const x of q) {
        const t = map[String(x.ticker).toUpperCase()]; if (!t) continue;
        const px = x.tngoLast ?? x.last ?? x.prevClose; if (px == null) continue;
        putQuote(t, px, x.prevClose, x.timestamp);
        putPrice(t, etDate(new Date(x.timestamp)), px);
      }
      log.push(`quotes: ${q.length}/${chunk.length}`);
    } catch (e) { log.push("quotes failed: " + e.message); }
  }
  // crypto: one call
  const cr = secs.filter(s => s.kind === "crypto");
  if (cr.length) {
    try {
      const q = await tiingo(env, `/tiingo/crypto/top?tickers=${cr.map(s => s.tiingo).join(",")}`);
      for (const x of q) {
        const s = cr.find(c => c.tiingo === x.ticker); const tb = (x.topOfBookData || [])[0];
        if (!s || !tb || tb.lastPrice == null) continue;
        const prev = await env.DB.prepare("SELECT close FROM prices WHERE ticker=? AND date<? ORDER BY date DESC LIMIT 1").bind(s.ticker, today).first();
        putQuote(s.ticker, tb.lastPrice, prev ? prev.close : null, tb.lastSaleTimestamp || new Date().toISOString());
        putPrice(s.ticker, today, tb.lastPrice);
      }
      log.push(`crypto: ${q.length}`);
    } catch (e) { log.push("crypto failed: " + e.message); }
  }
  // mutual funds: end-of-day only, refresh every 3h
  for (const s of secs.filter(s => s.kind === "fund")) {
    const last = await kvGet(env, "fund_at:" + s.ticker, true);
    if (last && Date.now() - +last < 3 * 3600e3) continue;
    try {
      const rows = await tiingo(env, `/tiingo/daily/${s.tiingo}/prices?startDate=${addDays(today, -10)}`);
      rows.forEach(r => putPrice(s.ticker, r.date.slice(0, 10), r.adjClose ?? r.close));
      const n = rows.length;
      if (n) putQuote(s.ticker, rows[n - 1].close, n > 1 ? rows[n - 2].close : null, rows[n - 1].date);
      await kvSet(env, "fund_at:" + s.ticker, String(Date.now()), true);
    } catch (e) { log.push(`fund ${s.ticker} failed: ${e.message}`); }
  }
  // history backfill: missing, or older than 30 days (to pick up dividend adjustments)
  const held = new Set(secs.map(s => s.ticker));
  const pending = await env.DB.prepare("SELECT COUNT(*) n FROM securities WHERE tiingo IS NOT NULL AND (hist_at IS NULL OR hist_at<?)").bind(addDays(today, -30)).first();
  const all = pending.n ? await heldSecurities(env, true) : [];
  const need = all.filter(s => !s.hist_at || (held.has(s.ticker) && s.hist_at < addDays(today, -30))).slice(0, backfillLimit);
  for (const s of need) {
    try {
      let rows;
      if (s.kind === "crypto") {
        const r = await tiingo(env, `/tiingo/crypto/prices?tickers=${s.tiingo}&startDate=${historyStart()}&resampleFreq=1day`);
        rows = ((r[0] || {}).priceData || []).map(x => [x.date.slice(0, 10), x.close]);
      } else {
        const r = await tiingo(env, `/tiingo/daily/${s.tiingo}/prices?startDate=${historyStart()}`);
        rows = r.map(x => [x.date.slice(0, 10), x.adjClose ?? x.close]);
        r.filter(x => x.splitFactor && x.splitFactor !== 1).forEach(x =>
          st.push(env.DB.prepare("INSERT OR REPLACE INTO splits(ticker,date,factor) VALUES(?,?,?)").bind(s.ticker, x.date.slice(0, 10), x.splitFactor)));
      }
      rows.filter(r => r[0] < today).forEach(([d, c]) => putPrice(s.ticker, d, c));
      st.push(env.DB.prepare("UPDATE securities SET hist_at=? WHERE ticker=?").bind(today, s.ticker));
      log.push(`history ${s.ticker}: ${rows.length}`);
    } catch (e) {
      log.push(`history ${s.ticker} failed: ${e.message}`);
      if (/404/.test(e.message)) st.push(env.DB.prepare("UPDATE securities SET hist_at=? WHERE ticker=?").bind(today, s.ticker));
    }
  }
  for (let i = 0; i < st.length; i += 90) await env.DB.batch(st.slice(i, i + 90));
  return log;
}

/* ---------------- scheduled update ---------------- */
async function runUpdate(env, { force = false, skipPlaid = false } = {}) {
  const log = [];
  const nowMs = Date.now();
  if (plaidOn(env) && !skipPlaid) {
    try { const n = await dedupeItems(env); if (n) log.push(`merged ${n} duplicate connection${n > 1 ? "s" : ""}`); } catch (e) { log.push("dedupe: " + e.message); }
    // Free Workers plan allows ~50 outside requests per run, so sync the stalest 2-3 logins each run.
    {
      const items = (await env.DB.prepare("SELECT * FROM items ORDER BY COALESCE(updated,'') ASC").all()).results
        .filter(it => force || !it.updated || nowMs - Date.parse(it.updated) > 110 * 60e3).slice(0, force ? 3 : 2);
      for (const it of items) {
        try { const n = await syncItem(env, it); log.push(`plaid ${it.institution}: ok` + (n && n.length ? ` (${n.join('; ')})` : "")); }
        catch (e) { log.push(`plaid ${it.institution}: ${e.message}`); }
      }
    }
  }
  try { log.push(...(await updatePrices(env, { backfillLimit: force ? (skipPlaid ? 8 : 4) : 12 }))); }
  catch (e) { log.push("prices: " + e.message); }
  // New merchants get an AI label within the hour.
  if (!skipPlaid) {
    const la = +((await kvGet(env, "label_at", true)) || 0);
    if (Date.now() - la > 55 * 60e3) {
      try { log.push(...(await labelMerchants(env, { batches: 3, lookups: 3 }))); } catch (e) { log.push("labels: " + e.message); }
      await kvSet(env, "label_at", String(Date.now()), true);
    }
  }
  const d = await buildDash(env);
  await env.DB.prepare("INSERT OR REPLACE INTO snapshots(ts,net,assets,debts,invested) VALUES(?,?,?,?,?)")
    .bind(etDate(), d.totals.net, d.totals.assets, d.totals.debts, d.totals.invested).run();
  await kvSet(env, "last_log", { at: new Date().toISOString(), log });
  return { log };
}

/* ---------------- dashboard model ---------------- */
async function buildDash(env) {
  const DB = env.DB;
  const [accts, holds, secs, quotes, items, snaps] = await Promise.all([
    DB.prepare("SELECT * FROM accounts").all(),
    DB.prepare("SELECT * FROM holdings").all(),
    DB.prepare("SELECT * FROM securities").all(),
    DB.prepare("SELECT * FROM quotes").all(),
    // One pass over each table, grouped by connection. (Per-connection subqueries re-scanned all
    // transactions for every connection and were most of the database reads.)
    (async () => {
      const [it, ac, tf, xf] = await Promise.all([
        DB.prepare("SELECT item_id,kind,institution,updated,error,created,tx_days FROM items ORDER BY institution").all(),
        DB.prepare("SELECT id,item_id,type,balance FROM accounts WHERE item_id IS NOT NULL").all(),
        DB.prepare("SELECT account_id a, MIN(date) d FROM txns GROUP BY account_id").all(),
        DB.prepare("SELECT account_id a, MIN(date) d FROM inv_txns GROUP BY account_id").all(),
      ]);
      const itemOf = Object.fromEntries(ac.results.map(a => [a.id, a.item_id]));
      const minBy = rows => { const m = {}; for (const r of rows) { const i = itemOf[r.a]; if (i && (!m[i] || r.d < m[i])) m[i] = r.d; } return m; };
      const txFrom = minBy(tf.results), invFrom = minBy(xf.results);
      return { results: it.results.map(i => ({ ...i,
        bank_accts: ac.results.filter(a => a.item_id === i.item_id && (a.type === "depository" || a.type === "credit")).length,
        tx_from: txFrom[i.item_id] || null, inv_from: invFrom[i.item_id] || null,
        inv_accts: ac.results.filter(a => a.item_id === i.item_id && a.type === "investment" && a.balance > 1).length })) };
    })(),
    DB.prepare("SELECT ts d, net FROM snapshots ORDER BY ts").all(),
  ]);
  const secMap = Object.fromEntries(secs.results.map(s => [s.ticker, s]));
  const qMap = Object.fromEntries(quotes.results.map(q => [q.ticker, q]));
  const tickers = [...new Set(holds.results.map(h => h.ticker).filter(t => t !== "CASH"))];
  const today = etDate();
  const H = await histCache(env, holds.results, accts.results, qMap, today);

  const livePx = t => qMap[t]?.price ?? H.base.pLast[t] ?? null;
  const rows = holds.results.map(h => {
    const px = h.ticker === "CASH" ? 1 : (livePx(h.ticker) ?? h.inst_price ?? 0);
    return { a: h.account_id, t: h.ticker, q: h.qty, cb: h.cost, px, instPx: h.inst_price, instAsof: h.inst_asof, val: h.qty * px };
  });

  // accounts
  const byAcct = {};
  rows.forEach(r => byAcct[r.a] = (byAcct[r.a] || 0) + r.val);
  const accounts = accts.results.map(a => {
    const meta = a.meta ? JSON.parse(a.meta) : null;
    let bal = a.balance, accrued = 0;
    if (byAcct[a.id] != null) bal = byAcct[a.id];
    if (meta && meta.deposits) {
      bal = meta.deposits.reduce((s, d) => s + d[0], 0);
      meta.deposits.forEach(([amt, d]) => { const days = Math.max(0, (Date.now() - new Date(d + "T12:00:00-08:00")) / 864e5); accrued += amt * (Math.pow(1 + (meta.apy || 0), days / 365) - 1); });
    }
    return { id: a.id, source: a.source, item_id: a.item_id, name: a.name, mask: a.mask, grp: a.grp, institution: a.institution, balance: bal, reported: a.balance, asof: a.asof, note: a.note, meta, accrued, holdings: byAcct[a.id] != null };
  });
  let assets = 0, debts = 0, accrued = 0;
  accounts.forEach(a => { if (a.balance < 0) debts += a.balance; else assets += a.balance; accrued += a.accrued; });
  const invested = rows.filter(r => r.t !== "CASH").reduce((s, r) => s + r.val, 0);

  const positions = tickers.map(t => {
    const s = secMap[t] || {}; const q = qMap[t];
    const anchors = { d1: q?.prev_close ?? null, ...(H.anchors[t] || {}) };
    return { t, name: s.name || t, kind: s.kind || "other", px: livePx(t), asof: q?.asof || null, anchors, hist: !!s.hist_at };
  });
  const histSet = new Set(H.histTickers);
  const coveredVal = rows.filter(r => r.t !== "CASH" && histSet.has(r.t)).reduce((s, r) => s + r.val, 0);
  // spending (live from Plaid transactions when a bank/card is linked)
  const spending = await buildSpending(env, accounts, items.results);
  let recon = null;
  if (spending) {
    const L = spending.ledger.map(r => ({ id: r[0], d: r[1], a: r[2], k: r[3], m: r[5], p: r[7], untracked: r[13], funded: r[14] }));
    const rsig = `r7|${H.sig}|${await sha(L.map(r => r.id + r.k + r.a + (r.untracked ? "u" : "")).join(","))}|${Math.round(assets + debts)}`;
    const cached = await kvGet(env, "recon");
    if (cached && cached.sig === rsig) recon = cached.data;
    else {
      try {
        const b = { dates: H.base.dates, port: { idx: H.base.port.idx.slice(), val: H.base.port.val.slice(), gain: H.base.port.gain.slice() } };
        patchToday({ ...H.base, port: b.port, acct: {}, bench: {} }, H.cur, t => qMap[t]?.price ?? null);
        recon = await reconcile(env, accounts, rows, L, spending.bankIds, b, today);
        recon.actualToday = Math.round(assets + debts + accrued);   // manual accounts include their estimated interest, as the rebuild does
        await kvSet(env, "recon", { sig: rsig, data: recon });
      } catch (e) { console.error("recon", e); recon = { error: String(e.message) }; }
    }
    delete spending.bankIds;
  }
  const lastLog = await kvGet(env, "last_log");

  let perf = null;
  try { perf = finishPerf(patchToday(H.base, H.cur, t => qMap[t]?.price ?? null), today); } catch (e) { console.error("perf", e); perf = { error: String(e.message) }; }
  const out = {
    perf,
    builtAt: new Date().toISOString(), today, plaid: plaidOn(env),
    items: items.results, lastLog,
    accounts, rows, positions,
    totals: { net: assets + debts, assets, debts, invested, accrued, histCoverage: invested ? coveredVal / invested : 0 },
    netHistory: snaps.results.map(s => [s.d, s.net]),
    spending, recon,
  };
  await kvSet(env, "dash", out);
  return out;
}

/* ---------------- time-weighted performance ----------------
   Rebuild end-of-day share counts per account from today's holdings and the trade history,
   then chain daily returns: r_t = Σ q_{t-1}(p_t − p_{t−1}) / Σ q_{t-1} p_{t−1}.
   Buys, sells and transfers change q but never count as gains, so deposits don't inflate returns.
   Prices are dividend- and split-adjusted closes, so this is a total return on the invested (non-cash) part.

   The full history (≈70k price rows) is rebuilt at most once a day and cached; the 30-minute runs only
   recompute today's point from live quotes (patchToday), which keeps D1 reads far under the free limit. */
// Stock-plan pass-through, off unless PASS_THROUGH_INSTITUTIONS is set (comma-separated name prefixes, e.g.
// "E*TRADE,Morgan Stanley at Work"). For accounts where RSUs vest and are sold within days and Plaid reports only
// part of the trail: the proceeds count as income when they reach checking, so the account is left out of the
// holdings history and the net worth rebuild.
async function passThroughIds(env) {
  const names = String(env.PASS_THROUGH_INSTITUTIONS || "").toLowerCase().split(",").map(s => s.trim()).filter(Boolean);
  if (!names.length) return new Set();
  const all = (await env.DB.prepare("SELECT id, institution FROM accounts").all()).results;
  return new Set(all.filter(a => names.some(n => String(a.institution || "").toLowerCase().startsWith(n))).map(a => a.id));
}
async function computePerfBase(env, cur, accounts, series, today) {
  const skip = await passThroughIds(env);
  for (const k of Object.keys(cur)) if (skip.has(k.split("|")[0])) delete cur[k];
  const DB = env.DB;
  const [tx, splitsR] = await Promise.all([
    DB.prepare("SELECT account_id a, date d, ticker t, type, subtype, qty FROM inv_txns WHERE ticker<>'CASH' AND type IN ('buy','sell','transfer') AND date>=?").bind(historyStart()).all(),
    DB.prepare("SELECT ticker t, date d, factor f FROM splits").all(),
  ]);
  tx.results = tx.results.filter(e => !skip.has(e.a));
  // Where an account's Plaid trade history begins; before that, fall back to paired transfers.
  const histStart = {}; tx.results.forEach(e => { if (!histStart[e.a] || e.d < histStart[e.a]) histStart[e.a] = e.d; });
  const hasHist = new Set(Object.keys(histStart));
  const coveredAt = (a, d) => histStart[a] && histStart[a] <= d;
  const events = tx.results.filter(e => e.subtype !== "split").map(e => ({ a: e.a, t: e.t, d: e.d, q: e.qty }));
  const curAccts = [...new Set(Object.keys(cur).map(k => k.split("|")[0]))];
  for (const e of tx.results) {
    if (e.type !== "transfer" || e.qty >= 0) continue;
    const matched = tx.results.some(o => o.t === e.t && o.type === "transfer" && o.qty > 0 && Math.abs(Date.parse(o.d) - Date.parse(e.d)) < 12 * 864e5);
    if (matched) continue;
    const dest = curAccts.filter(a => a !== e.a && !coveredAt(a, e.d) && cur[a + "|" + e.t] > 0).sort((x, y) => cur[y + "|" + e.t] - cur[x + "|" + e.t])[0];
    if (dest) events.push({ a: dest, t: e.t, d: e.d, q: -e.qty });
  }
  const splits = {}; splitsR.results.forEach(s => (splits[s.t] ||= []).push(s));
  events.forEach(e => (splits[e.t] || []).forEach(s => { if (s.d > e.d) e.q *= s.f; }));

  const from = historyStart(), dset = new Set(); Object.values(series).forEach(s => s.forEach(([d]) => { if (d >= from && d < today) dset.add(d); }));
  dset.add(today);
  const dates = [...dset].sort(); const N = dates.length;
  const di = d => { let lo = 0, hi = N - 1, ans = N - 1; while (lo <= hi) { const m = (lo + hi) >> 1; if (dates[m] >= d) { ans = m; hi = m - 1; } else lo = m + 1; } return ans; };
  const px = {};
  const priceArr = t => {
    if (px[t] !== undefined) return px[t];
    const s = series[t]; if (!s || !s.length) return (px[t] = null);
    const arr = new Array(N).fill(null); let j = 0, last = null;
    for (let i = 0; i < N; i++) { while (j < s.length && s[j][0] <= dates[i]) { last = s[j][1]; j++; } arr[i] = last; }
    return (px[t] = arr);
  };
  const keys = new Set(Object.keys(cur)); events.forEach(e => keys.add(e.a + "|" + e.t));
  const evBy = {}; events.forEach(e => { const k = e.a + "|" + e.t; const i = di(e.d); ((evBy[k] ||= {})[i] = (evBy[k][i] || 0) + e.q); });
  const Q = {};
  for (const k of keys) {
    const arr = new Float64Array(N); let q = cur[k] || 0; const ev = evBy[k] || {};
    for (let i = N - 1; i >= 0; i--) { arr[i] = Math.max(0, q); q -= ev[i] || 0; }
    Q[k] = arr;
  }
  const chain = ks => {
    const idx = new Array(N), val = new Array(N), gain = new Array(N); let level = 1, cum = 0;
    for (let i = 0; i < N; i++) {
      let num = 0, den = 0, v = 0;
      for (const k of ks) {
        const p = priceArr(k.slice(k.indexOf("|") + 1)); if (!p) continue;
        const q0 = i ? Q[k][i - 1] : 0, q1 = Q[k][i];
        if (p[i] != null) v += q1 * p[i];
        if (i && q0 && p[i - 1] != null && p[i] != null) { num += q0 * (p[i] - p[i - 1]); den += q0 * p[i - 1]; }
      }
      if (den > 0) level *= 1 + num / den;
      cum += num; idx[i] = level; val[i] = v; gain[i] = cum;
    }
    return { idx, val, gain };
  };
  const allKeys = [...keys];
  const port = chain(allKeys);
  const acct = {};
  for (const a of new Set(allKeys.map(k => k.split("|")[0]))) acct[a] = chain(allKeys.filter(k => k.startsWith(a + "|"))).idx;
  const bench = {};
  for (const [t, name] of BENCH) { const p = priceArr(t); if (p) bench[t] = { name, px: p }; }
  const tickers = [...new Set(allKeys.map(k => k.split("|")[1]))];
  return {
    dates, port, acct, bench,
    // what patchToday needs to redo the last day from live quotes
    prevQ: Object.fromEntries(allKeys.map(k => [k, N > 1 ? Q[k][N - 2] : 0])),
    pPrev: Object.fromEntries(tickers.filter(t => priceArr(t)).map(t => [t, N > 1 ? priceArr(t)[N - 2] : null])),
    pLast: Object.fromEntries(tickers.filter(t => priceArr(t)).map(t => [t, priceArr(t)[N - 1]])),
    missing: tickers.filter(t => !priceArr(t)),
    historyFrom: dates.find((d, i) => port.val[i] > 0) || dates[0],
  };
}

// Recompute today's point (last index) from current holdings and live quotes.
function patchToday(base, cur, livePx) {
  const N = base.dates.length; if (N < 2) return base;
  const px = t => livePx(t) ?? base.pLast[t] ?? null;
  const step = (keys, prevIdx, prevGain) => {
    let num = 0, den = 0, v = 0;
    for (const k of keys) {
      const t = k.slice(k.indexOf("|") + 1), p1 = px(t), p0 = base.pPrev[t];
      if (p1 == null) continue;
      v += (cur[k] || 0) * p1;
      const q0 = base.prevQ[k] || 0;
      if (q0 && p0 != null) { num += q0 * (p1 - p0); den += q0 * p0; }
    }
    return { idx: prevIdx * (den > 0 ? 1 + num / den : 1), val: v, gain: prevGain + num };
  };
  const keys = [...new Set([...Object.keys(base.prevQ), ...Object.keys(cur)])];
  const P = base.port, last = step(keys, P.idx[N - 2], P.gain[N - 2]);
  P.idx[N - 1] = last.idx; P.val[N - 1] = last.val; P.gain[N - 1] = last.gain;
  for (const a in base.acct) base.acct[a][N - 1] = step(keys.filter(k => k.startsWith(a + "|")), base.acct[a][N - 2], 0).idx;
  for (const t in base.bench) { const p = livePx(t); if (p != null) base.bench[t].px[N - 1] = p; }
  return base;
}

// Period table (TWR, dollar gain, Modified Dietz %) from the daily arrays.
function finishPerf(base, today) {
  const { dates, port, acct, bench } = base; const N = dates.length;
  const periods = perfPeriods(dates, today);
  const ret = (idx, p) => idx[N - 1] / idx[p.i] - 1;
  const table = periods.map(p => {
    const g = port.gain[N - 1] - port.gain[p.i];
    const T = Date.parse(today) - Date.parse(dates[p.i]) || 1;
    let added = 0, wAdded = 0;
    for (let i = p.i + 1; i < N; i++) {
      const f = (port.val[i] - port.val[i - 1]) - (port.gain[i] - port.gain[i - 1]);
      added += f; wAdded += f * Math.max(0, (Date.parse(today) - Date.parse(dates[i])) / T);
    }
    const b = port.val[p.i] + wAdded;
    const row = { k: p.k, label: p.label, from: dates[p.i], days: p.days, you: ret(port.idx, p),
      gain: Math.round(g * 100) / 100, added: Math.round(added), startValue: Math.round(port.val[p.i]), mwr: b > 0 ? g / b : null };
    for (const t in bench) row[t] = bench[t].px[p.i] ? ret(bench[t].px, p) : null;
    return row;
  });
  const acctTable = {};
  for (const a in acct) acctTable[a] = periods.map(p => acct[a][N - 1] !== 1 || acct[a][p.i] !== 1 ? ret(acct[a], p) : null);
  const r6 = x => x == null ? null : Math.round(x * 1e6) / 1e6;
  return {
    dates, twr: port.idx.map(r6), value: port.val.map(v => Math.round(v)), gain: port.gain.map(v => Math.round(v * 100) / 100),
    bench: Object.fromEntries(Object.entries(bench).map(([t, b]) => [t, { name: b.name, px: b.px.map(r6) }])),
    table, acctTable, periods: periods.map(p => ({ k: p.k, label: p.label })), missing: base.missing, historyFrom: base.historyFrom,
  };
}

const CACHE_V = 4;
async function sha(txt) { return b64u(await crypto.subtle.digest("SHA-256", enc.encode(txt))).slice(0, 16); }
// Daily-history cache: rebuilt only when the day, price history, trades or holdings change.
async function histCache(env, holds, accts, qMap, today) {
  const cur = {};
  holds.forEach(h => { if (h.ticker !== "CASH") cur[h.account_id + "|" + h.ticker] = (cur[h.account_id + "|" + h.ticker] || 0) + h.qty; });
  const holdSig = await sha(Object.entries(cur).sort().map(([k, q]) => k + ":" + q.toFixed(4)).join(","));
  const m = await env.DB.prepare(`SELECT (SELECT MAX(date) FROM prices WHERE date<?1) pd, (SELECT MAX(rowid) FROM inv_txns) nt,
    (SELECT COUNT(*) || ':' || MAX(hist_at) FROM securities WHERE hist_at IS NOT NULL) hs, (SELECT COUNT(*) FROM splits) ns`).bind(today).first();
  const sig = [CACHE_V, today, m.pd, m.nt, m.hs, m.ns, holdSig].join("|");
  const c = await kvGet(env, "histcache");
  if (c && c.sig === sig) return { ...c, cur };

  const pr = await env.DB.prepare("SELECT ticker,date,close FROM prices WHERE date>=? AND date<? ORDER BY date").bind(historyStart(), today).all();
  const series = {};
  for (const r of pr.results) (series[r.ticker] ||= []).push([r.date, r.close]);
  for (const t in series) if (qMap[t]?.price != null) series[t].push([today, qMap[t].price]);
  const accounts = accts.map(a => ({ id: a.id, mask: a.mask }));
  const base = await computePerfBase(env, cur, accounts, series, today);
  // per-position anchor prices for the positions list
  const defs = { w1: -7, m1: -30, m3: -91, m6: -182, ytd: "ytd", y1: -365, y2: -730 };
  const priceAt = (sr, d) => { let lo = 0, hi = sr.length - 1, ans = null; while (lo <= hi) { const k = (lo + hi) >> 1; if (sr[k][0] <= d) { ans = sr[k][1]; lo = k + 1; } else hi = k - 1; } return ans; };
  const anchors = {};
  for (const t of new Set(holds.map(h => h.ticker))) {
    const sr = series[t]; if (!sr) continue; anchors[t] = {};
    for (const [k, v] of Object.entries(defs)) {
      const d = v === "ytd" ? `${today.slice(0, 4) - 1}-12-31` : addDays(today, v);
      anchors[t][k] = sr[0][0] <= d ? priceAt(sr, d) : null;
    }
  }
  const histTickers = Object.keys(series).filter(t => series[t].length > 20);
  const out = { sig, base, anchors, histTickers, builtAt: new Date().toISOString() };
  await kvSet(env, "histcache", out);
  return { ...out, cur };
}

function perfPeriods(dates, today) {
  const N = dates.length;
  const at = d => { let i = 0; for (let j = 0; j < N; j++) if (dates[j] <= d) i = j; return i; };
  const yr = +today.slice(0, 4);
  const defs = [["d1", "1D", null], ["w1", "1W", -7], ["m1", "1M", -30], ["m3", "3M", -91], ["m6", "6M", -182], ["ytd", "YTD", `${yr - 1}-12-31`], ["y1", "1Y", -365], ["y2", "2Y", -730]];
  return defs.map(([k, label, v]) => {
    let i;
    if (v === null) { i = N - 2; while (i > 0 && new Date(dates[i] + "T12:00:00Z").getUTCDay() % 6 === 0) i--; }
    else i = at(typeof v === "number" ? addDays(today, v) : v);
    return { k, label, i: Math.max(0, i), days: (Date.parse(today) - Date.parse(dates[Math.max(0, i)])) / 864e5 };
  });
}

const DEFAULT_RULES = {
  rent: [],   // Plaid's own rent category is used; for anything it misses, set the merchant to "Rent" in the Spending tab
  saving: ["robinhood", "fidelity", "m1 finance", "m1 invest", "m1 payments", "schwab brokerage", "coinbase", "wealthfront", "betterment"],
  p2p: ["zelle", "venmo", "cash app", "paypal"],
  income: ["payroll", "direct dep"],
};
// Category overrides you set on a merchant. Special names change how the money is counted.
const SPECIAL = { "Income": "income", "Other income": "other_in", "Investing": "saving", "Rent": "rent", "Sent to people": "p2p", "Transfer (ignore)": "transfer" };
// Merchant key: same business → same key, so one label or fix covers every order.
// Drops card-processor prefixes (SQ *, TST*, DD *…) and order/reference codes (any token with a digit).
const mkey = t => {
  let n = (t.merchant || t.name || "").toLowerCase().replace(/,?effective.*$/, "");
  n = n.replace(/^(sq|tst|dd|pp|py|spo|sp|cke|gdp|roc|snack|bites|nyx|ott|helopay|sumup|geidea|paymob|fawry|in|tcb|mpos|jim\.com)\s*[*-]\s*/, "");
  n = n.split(/[\s*#~:/]+/).filter(w => w && !/\d/.test(w)).join(" ");
  return n.replace(/\s+/g, " ").trim().slice(0, 60);
};

function classify(t, rules, catmap, labels) {
  const s = ((t.merchant || "") + " " + (t.name || "")).toLowerCase();
  const has = list => list.some(w => s.includes(w));
  const det = t.detail || "", out = t.amount > 0;
  const key = mkey(t);
  const ov = catmap[key];
  if (ov) {
    if (SPECIAL[ov]) return [SPECIAL[ov], SPECIAL[ov] === "transfer" ? "TRANSFER" : ov, "user"];
    return [out ? "spend" : "refund", /^[A-Z_]+$/.test(ov) ? plaidToCat(ov, "") : ov, "user"];
  }
  if (t.cat === "LOAN_PAYMENTS") return ["transfer", "CARD_PAYMENT", "rule"];
  if (has(rules.rent)) return ["rent", "Rent", "rule"];
  if (has(rules.saving) || /INVESTMENT_AND_RETIREMENT/.test(det)) return ["saving", "Investing", "rule"];
  if (!out) {
    if (t.cat === "INCOME" || has(rules.income)) return ["income", "Income", "rule"];
    if (has(rules.p2p) || /FROM_APPS/.test(det)) return ["p2p", "Sent to people", "rule"];
    if (t.cat === "TRANSFER_IN") return /ACCOUNT_TRANSFER/.test(det) ? ["transfer", "TRANSFER", "rule"] : ["other_in", "Other income", "rule"];
  } else {
    if (det === "RENT_AND_UTILITIES_RENT") return ["rent", "Rent", "rule"];
    if (t.cat === "TRANSFER_OUT") return (has(rules.p2p) || /FROM_APPS/.test(det)) ? ["p2p", "Sent to people", "rule"] : ["transfer", "TRANSFER", "rule"];
    if (t.cat === "TRANSFER_IN" || t.cat === "INCOME") return ["transfer", "TRANSFER", "rule"];
  }
  const L = labels && labels[key];
  if (L) return [out ? "spend" : "refund", L.category, L.source, L.confidence, L.note];
  return [out ? "spend" : "refund", plaidToCat(t.cat, det), "plaid"];
}

async function buildSpending(env, accounts, items) {
  const any = await env.DB.prepare("SELECT 1 x FROM txns LIMIT 1").first();
  if (!any) return null;
  const rules = { ...DEFAULT_RULES, ...((await kvGet(env, "rules")) || {}) };
  const catmap = (await kvGet(env, "catmap")) || {};
  const budgets = (await kvGet(env, "budgets")) || {};
  const labels = Object.fromEntries((await env.DB.prepare("SELECT key,category,confidence,source,note FROM merchant_labels").all()).results.map(r => [r.key, r]));
  const txmap = (await kvGet(env, "txmap")) || {};
  const paybacks = (await kvGet(env, "paybacks")) || {};
  const bank = accounts.filter(a => a.source === "plaid" && (a.grp === "Cash" || a.grp === "Credit cards"));
  const bankIdx = Object.fromEntries(bank.map((a, i) => [a.id, i]));
  const r = await env.DB.prepare("SELECT id,account_id,date,name,merchant,amount,cat,detail,pending FROM txns WHERE date>=? ORDER BY date DESC").bind(historyStart()).all();
  const tx = r.results.filter(t => t.account_id in bankIdx);
  // Complete data starts when every linked bank/card account has history.
  const firstBy = {}; tx.forEach(t => { if (!firstBy[t.account_id] || t.date < firstBy[t.account_id]) firstBy[t.account_id] = t.date; });
  // A connection that asked Plaid for 24 months has everything since then; an account that starts later
  // simply didn't exist yet. Only 90-day connections cut history short.
  const txDays = Object.fromEntries(items.map(i => [i.item_id, i.tx_days || 0]));
  const covStart = a => (txDays[a.item_id] || 0) >= 730 ? addDays(etDate(), -729) : firstBy[a.id];
  const completeFrom = bank.filter(a => firstBy[a.id]).map(covStart).sort().at(-1) || null;
  const checkingIds = new Set(bank.filter(a => a.grp === "Cash").map(a => a.id));
  const missingChecking = bank.filter(a => checkingIds.has(a.id) && !firstBy[a.id]).map(a => ({ id: a.id, name: a.name, mask: a.mask, item_id: a.item_id }));
  // Some issuers (Capital One) share only ~90 days through Plaid. Card payments made from checking before an
  // issuer's history starts stand in for that card's spending, so monthly totals stay right.
  const instFirst = {};
  for (const a of bank.filter(a => a.grp === "Credit cards" && firstBy[a.id])) {
    const k = (a.institution || "").toLowerCase();
    if (!instFirst[k] || firstBy[a.id] < instFirst[k]) instFirst[k] = firstBy[a.id];
  }
  const ALIAS = { "wells fargo": ["wells fargo", "wf credit card"], "capital one": ["capital one"], "chase": ["chase"], "american express": ["amex", "american express"] };
  const cardGaps = {};
  const gapCard = t => {
    if (t.cat !== "LOAN_PAYMENTS" || t.amount <= 0 || !checkingIds.has(t.account_id)) return null;
    const s = ((t.merchant || "") + " " + (t.name || "")).toLowerCase();
    for (const [inst, first] of Object.entries(instFirst)) {
      if (t.date < first && (ALIAS[inst] || [inst]).some(w => s.includes(w))) return [inst, first];
    }
    return null;
  };
  // ledger row: [id, date, amount (+ = money out), kind, category, merchant, account index, pending, merchant key, source, confidence, note]
  const ledger = tx.map(t => {
    // Paying the PayPal Cashback Mastercard: that card funds PayPal purchases, which PayPal already itemizes,
    // so its payment is a transfer, not spending (PayPal also reports each payment twice).
    if (/cashback master/i.test((t.merchant || "") + " " + (t.name || "")))
      return [t.id, t.date, Math.round(t.amount * 100) / 100, "transfer", "TRANSFER", (t.merchant || t.name || "").slice(0, 48), bankIdx[t.account_id], t.pending ? 1 : 0, mkey(t), "rule", null, null, "→ PayPal Cashback Mastercard (pays for PayPal purchases)", 0];
    const g = gapCard(t);
    if (g) {
      const c = cardGaps[g[0]] ||= { institution: g[0], from: g[1], paidSince: t.date, total: 0 };
      if (t.date < c.paidSince) c.paidSince = t.date; c.total += t.amount;
      return [t.id, t.date, Math.round(t.amount * 100) / 100, "spend_est", "Not itemized", (t.merchant || t.name || "").slice(0, 48), bankIdx[t.account_id], 0, mkey(t), "est", null, `Payment to a card whose transactions before ${g[1]} aren't available; used as an estimate of that card's spending`];
    }
    let [k, c, src, conf, note] = classify(t, rules, catmap, labels);
    const ov = txmap[t.id];
    if (ov && SPECIAL[ov]) { k = SPECIAL[ov]; c = k === "transfer" ? "TRANSFER" : ov; src = "user"; }
    else if (ov) { k = t.amount > 0 ? "spend" : "refund"; c = ov; src = "user"; }
    return [t.id, t.date, Math.round(t.amount * 100) / 100, k, c, (t.merchant || t.name || "").slice(0, 48), bankIdx[t.account_id], t.pending ? 1 : 0, mkey(t), src, conf ?? null, note || null, null, 0];
  });
  // Paybacks you confirmed: money from a friend for a purchase counts as a refund of that purchase,
  // so the purchase's category shows what you actually paid.
  const rowById = Object.fromEntries(ledger.map(r => [r[0], r]));
  for (const [inc, exp] of Object.entries(paybacks)) {
    const r = rowById[inc], e = rowById[exp];
    if (!r || !e || exp === "none") continue;
    r[3] = "refund"; r[4] = e[3] === "rent" ? "Rent" : e[4]; r[9] = "user";
    r[12] = `Paid back for ${e[5]} on ${e[1]}`;
  }
  // Generic card credits ("PURCHASE ADJUSTMENT", reversals): take the category of the same-amount
  // purchase on that card in the 120 days before, so a reversed charge cancels in its own category.
  {
    const used = new Set(), buys = {};
    for (const r of ledger) if (r[3] === "spend" && r[2] > 0) (buys[r[6] + "|" + r[2].toFixed(2)] ||= []).push(r);
    for (const r of ledger) {
      if (r[3] !== "refund" || r[9] === "user" || !(r[4] === "Other" || /adjustment|reversal|credit/i.test(r[5]))) continue;
      const day = d => Date.parse(d) / 864e5;
      const m = (buys[r[6] + "|" + (-r[2]).toFixed(2)] || []).filter(b => !used.has(b[0]) && day(r[1]) - day(b[1]) >= 0 && day(r[1]) - day(b[1]) <= 120)
        .sort((a, b) => b[1].localeCompare(a[1]))[0];
      if (!m) continue;
      used.add(m[0]); r[4] = m[4]; r[12] = `Reverses ${m[5]} on ${m[1]}`;
    }
  }
  // Transfers: pair each outflow with an equal inflow in another of your accounts.
  const invCash = (await env.DB.prepare("SELECT id, account_id, date, amount FROM inv_txns WHERE ticker='CASH' AND type='transfer' AND date>=?").bind(historyStart()).all()).results;
  const manualDeps = []; accounts.filter(a => a.meta && a.meta.deposits).forEach(a => a.meta.deposits.forEach(([amt, d], i) => manualDeps.push({ id: `man-${a.id}-${i}`, acct: a.id, date: d, amount: +amt })));
  const nameOf = Object.fromEntries(accounts.map(a => [a.id, a.name + (a.mask ? " ••" + a.mask : "")]));
  const byId = Object.fromEntries(ledger.map(r => [r[0], r]));
  const acctOf = Object.fromEntries(tx.map(t => [t.id, t.account_id]));
  const rawById = Object.fromEntries(tx.map(t => [t.id, t])); const rawOf_ = id => rawById[id];
  const partner = matchTransfers(ledger.map(r => ({ id: r[0], account_id: acctOf[r[0]], date: r[1], amount: r[2], pending: r[7], k: r[3] })), invCash, manualDeps, id => nameOf[id] || "another account");
  for (const r of ledger) {
    const pt = partner[r[0]];
    if (pt) { r[3] = pt.src === "bank" ? "transfer" : "saving"; if (r[3] === "transfer") r[4] = "TRANSFER"; else r[4] = "Investing"; r[12] = (r[2] > 0 ? "→ " : "← ") + pt.name; }
    else if (r[3] === "transfer" || r[3] === "saving") r[13] = 1;   // money moved to/from an account the dashboard doesn't track
  }
  // Venmo / PayPal payments funded straight from a bank or card show up twice: as the payment (with its note)
  // in the wallet, and as a plain "Venmo $X" charge at the bank. Keep the wallet side; the bank side is a transfer.
  const walletIds = new Set(bank.filter(a => /venmo|paypal/i.test(a.institution || "")).map(a => a.id));
  if (walletIds.size) {
    const walletOut = ledger.filter(r => walletIds.has(acctOf[r[0]]) && r[2] > 0 && !r[7] && (r[3] !== "transfer" || /cashback master/i.test(r[5])));
    const used = new Set();
    for (const r of ledger) {
      if (walletIds.has(acctOf[r[0]]) || r[2] <= 0 || r[12] || r[7]) continue;
      const t = rawOf_(r[0]);
      if (!/venmo|paypal|\bpp\s?\*/i.test(((t.merchant || "") + " " + (t.name || "")))) continue;
      let best = null, bd = 9;
      for (const w of walletOut) {
        if (used.has(w[0]) || Math.abs(w[2] - r[2]) > 0.01) continue;
        const dd = (Date.parse(r[1]) - Date.parse(w[1])) / 864e5;   // bank usually posts 0-3 days after
        if (dd >= -1 && dd <= 4 && Math.abs(dd) < bd) { best = w; bd = Math.abs(dd); }
      }
      if (best) {
        used.add(best[0]);
        const walletName = /paypal|\bpp\s?\*/i.test((t.name || "") + " " + (t.merchant || "")) ? "PayPal" : "Venmo";
        r[3] = "transfer"; r[4] = "TRANSFER"; r[12] = "→ " + walletName + " (funded a payment)"; r[13] = 0;
        best[14] = 1;   // wallet payment funded by the bank: its money left through the bank, not the wallet balance
      }
    }
  }
  // A card payment from checking with no matching payment on a linked card is paying a card we can't see
  // (Capital One before its history starts, a closed or replaced card). Its amount stands in for that card's spending.
  const rawOf = Object.fromEntries(tx.map(t => [t.id, t]));
  for (const r of ledger) {
    const t = rawOf[r[0]];
    const unseenCard = r[13] && t.detail === "LOAN_PAYMENTS_CREDIT_CARD_PAYMENT" && r[2] > 0 && checkingIds.has(t.account_id) && !/cashback master/i.test((t.merchant || "") + " " + (t.name || ""));
    const movedBalance = !txmap[t.id] && /last statement bal|balance transfer from/i.test(t.name || "") && r[2] > 0;
    if ((unseenCard && !txmap[t.id]) || movedBalance) {
      r[3] = "spend_est"; r[4] = "Not itemized"; r[9] = "est"; r[13] = 0;
      r[11] = unseenCard ? "Payment to a card whose purchases aren't available; counted as that card's spending" : "Balance carried over from a replaced card; counted as that card's spending";
    }
  }
  const rec = [];
  for (const it of items) {
    const s = await kvGet(env, "recurring:" + it.item_id);
    if (s) rec.push(...(s.outflow || []).map(x => ({ name: x.merchant_name || x.description, amount: x.last_amount?.amount ?? x.average_amount?.amount, freq: x.frequency, last: x.last_date, next: x.predicted_next_date, active: x.is_active, status: x.status, cat: x.personal_finance_category?.primary })));
  }
  return {
    ledger, accounts: bank.map(a => ({ name: a.name, mask: a.mask, first: firstBy[a.id] || null, item_id: a.item_id })), completeFrom, missingChecking,
    budgets, catmap, recurring: rec, special: Object.keys(SPECIAL), cats: AI_CATS, cardGaps: Object.values(cardGaps),
    txmap, paybacks, bankIds: bankIdx,
    ai: { labeled: Object.keys(labels).length, unsure: Object.values(labels).filter(l => l.confidence < SURE).length, web: !!env.TAVILY_KEY },
  };
}

async function saveSettings(req, env, key) {
  const b = await req.json();
  const cur = (await kvGet(env, key)) || {};
  for (const [k, v] of Object.entries(b || {})) {
    const kk = String(k).slice(0, 60);
    if (v === null || v === "" || (key === "budgets" && !(+v > 0))) delete cur[kk];
    else cur[kk] = key === "budgets" ? Math.round(+v * 100) / 100 : String(v).slice(0, 40);
  }
  await kvSet(env, key, cur);
  await buildDash(env);
  return json({ ok: true });
}

/* ---------------- AI merchant labeling ----------------
   Each spending merchant is labeled once by a small model on Cloudflare Workers AI (zero data retention).
   The model only sees the merchant name, Plaid's guess and a typical amount. Low-confidence answers get a
   web lookup when a search key (TAVILY_KEY) is configured, otherwise they're flagged for review.
   Precedence when counting: your own fix > fixed rules > AI label > Plaid's category. */
const AI_MODEL = "@cf/google/gemma-4-26b-a4b-it";
const AI_CATS = ["Groceries", "Restaurants & coffee", "Shopping", "Transportation", "Car", "Travel", "Entertainment",
  "Subscriptions & software", "Utilities & phone", "Health & medical", "Personal care", "Sports & fitness", "Home",
  "Education", "Insurance", "Services", "Gifts & donations", "Fees & taxes", "Other"];
const SURE = 0.7;

// Plaid's categories translated into the same list, used until the AI has labeled a merchant.
function plaidToCat(cat, det) {
  det = det || "";
  if (/GROCER/.test(det)) return "Groceries";
  if (/GYMS|SPORTING_GOODS|FITNESS/.test(det)) return "Sports & fitness";
  if (/INSURANCE/.test(det)) return "Insurance";
  if (/AUTOMOTIVE|GAS|PARKING|TOLLS|CAR_DEALER/.test(det)) return /PARKING|TOLLS|GAS/.test(det) ? "Car" : "Car";
  if (/TAX/.test(det)) return "Fees & taxes";
  if (/DONATION/.test(det)) return "Gifts & donations";
  if (/EDUCATION/.test(det)) return "Education";
  return ({ FOOD_AND_DRINK: "Restaurants & coffee", GENERAL_MERCHANDISE: "Shopping", TRANSPORTATION: "Transportation", TRAVEL: "Travel",
    ENTERTAINMENT: "Entertainment", GENERAL_SERVICES: "Services", RENT_AND_UTILITIES: "Utilities & phone", MEDICAL: "Health & medical",
    PERSONAL_CARE: "Personal care", HOME_IMPROVEMENT: "Home", BANK_FEES: "Fees & taxes", GOVERNMENT_AND_NON_PROFIT: "Fees & taxes" })[cat] || "Other";
}
const normCat = c => AI_CATS.find(x => x.toLowerCase() === String(c || "").toLowerCase().trim()) || null;

function aiText(r) {
  if (!r) return "";
  if (typeof r === "string") return r;
  if (typeof r.response === "string") return r.response;
  if (r.response && typeof r.response === "object") return JSON.stringify(r.response);
  const c = r.choices && r.choices[0]; return (c && (c.message?.content || c.text)) || "";
}
function parseJsonArray(t) {
  const a = t.indexOf("["), b = t.lastIndexOf("]");
  if (a < 0 || b < a) throw new Error("no JSON in model reply");
  return JSON.parse(t.slice(a, b + 1));
}
async function askModel(env, system, user) {
  const r = await env.AI.run(AI_MODEL, { messages: [{ role: "system", content: system }, { role: "user", content: user }], max_tokens: 2500, temperature: 0, chat_template_kwargs: { enable_thinking: false } });
  return aiText(r);
}
const systemPrompt = env => `You categorize card and bank transactions for one person${env.HOME_REGION ? ` who lives in ${env.HOME_REGION}` : ""}.
For each merchant, say what the business most likely is and pick exactly one category from this list:
${AI_CATS.join(", ")}.
Guidance: gyms, martial arts, fencing, climbing, yoga studios, sports clubs and sporting goods are "Sports & fitness". Ride-hail, transit, scooters and bikeshare are "Transportation"; gas, parking, tolls, car rental subscriptions, repairs and car washes are "Car". Streaming, apps, AI tools and software are "Subscriptions & software". Phone, internet, power and water are "Utilities & phone". Haircuts, cosmetics and spas are "Personal care".
Give a confidence from 0 to 1: 0.9+ only when you recognize the business; below 0.7 when you are guessing from the name.
Reply with only a JSON array: [{"id": <number>, "what": "<short description of the business>", "category": "<one category>", "confidence": <0-1>}]`;

async function webSnippets(env, q) {
  const r = await fetch("https://api.tavily.com/search", { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + String(env.TAVILY_KEY).trim() },
    body: JSON.stringify({ query: q, max_results: 4, search_depth: "basic" }) });
  if (!r.ok) throw new Error("search " + r.status);
  const j = await r.json();
  return (j.results || []).map(x => `- ${x.title}: ${(x.content || "").slice(0, 280)}`).join("\n");
}

// Merchants that count as spending and have no label yet, biggest spend first.
async function unlabeledMerchants(env) {
  const rules = { ...DEFAULT_RULES, ...((await kvGet(env, "rules")) || {}) };
  const catmap = (await kvGet(env, "catmap")) || {};
  const done = new Set((await env.DB.prepare("SELECT key FROM merchant_labels").all()).results.map(r => r.key));
  const tx = (await env.DB.prepare("SELECT name,merchant,amount,cat,detail FROM txns WHERE date>=?").bind(historyStart()).all()).results;
  const m = {};
  for (const t of tx) {
    const k = mkey(t); if (!k || done.has(k) || catmap[k]) continue;
    const [kind] = classify(t, rules, catmap, {});
    if (kind !== "spend" && kind !== "refund") continue;
    const e = m[k] ||= { key: k, name: t.merchant || t.name, raw: t.name, cat: t.cat, det: t.detail, n: 0, total: 0 };
    e.n++; e.total += Math.abs(t.amount);
  }
  return Object.values(m).sort((a, b) => b.total - a.total);
}

async function labelMerchants(env, { batches = 4, lookups = 4 } = {}) {
  const log = [];
  if (!env.AI) return ["AI binding missing"];
  const todo = await unlabeledMerchants(env);
  const now = new Date().toISOString();
  for (let b = 0; b < batches && todo.length; b++) {
    const batch = todo.splice(0, 25);
    const bankTxt = e => (e.det || e.cat || "").toLowerCase().replace(/_/g, " ");
    const user = batch.map((e, i) => `${i + 1}. "${e.name}"${e.raw && e.raw !== e.name ? ` (card statement text: "${e.raw.slice(0, 60)}")` : ""} — bank's category: ${bankTxt(e) || "none"}; typical amount $${(e.total / e.n).toFixed(2)}`).join("\n");
    try {
      const out = parseJsonArray(await askModel(env, systemPrompt(env), user));
      const st = [];
      for (const o of out) {
        const e = batch[(+o.id || 0) - 1]; if (!e) continue;
        const cat = normCat(o.category) || "Other", conf = Math.max(0, Math.min(1, +o.confidence || 0));
        st.push(env.DB.prepare("INSERT OR REPLACE INTO merchant_labels(key,name,category,confidence,source,note,at,raw,bank,amt) VALUES(?,?,?,?,?,?,?,?,?,?)")
          .bind(e.key, e.name, cat, conf, "ai", String(o.what || "").slice(0, 120), now, (e.raw || "").slice(0, 80), e.det || e.cat || "", Math.round(e.total / e.n * 100) / 100));
      }
      if (st.length) await env.DB.batch(st);
      log.push(`labeled ${st.length}/${batch.length}`);
    } catch (e) { log.push("label batch failed: " + e.message); break; }
  }
  // Second opinion with a web search for the unsure ones.
  if (env.TAVILY_KEY && lookups) {
    const unsure = (await env.DB.prepare("SELECT key,name,category,note,confidence,raw,bank,amt FROM merchant_labels WHERE source='ai' AND confidence<? ORDER BY at LIMIT ?").bind(SURE, lookups).all()).results;
    for (const u of unsure) {
      try {
        const rawClean = (u.raw || "").replace(/[0-9#*~:/-]+/g, " ").replace(/\s+/g, " ").trim();
        const q = rawClean && !rawClean.toLowerCase().includes(u.name.toLowerCase()) ? `"${rawClean}" OR "${u.name}"` : `"${u.name}"`;
        const snip = await webSnippets(env, `${q} ${u.note && /in [A-Z]/.test(u.note) ? "" : "company"}`.trim());
        const bank = (u.bank || "").toLowerCase().replace(/_/g, " ");
        const ctx = `Merchant name: "${u.name}"${u.raw ? `\nCard statement text: "${u.raw}"` : ""}${bank ? `\nBank's category: ${bank}` : ""}${u.amt ? `\nTypical amount: $${u.amt}` : ""}\nYour earlier guess: ${u.note || "?"} (${u.category})`;
        const out = parseJsonArray(await askModel(env, systemPrompt(env), `${ctx}\n\nWeb search results (they may describe a DIFFERENT business that happens to share the name):\n${snip || "(none)"}\n\nOnly use a search result if it clearly matches the card statement text and the bank's category. If the statement text points elsewhere (for example a ticketing or brand code), trust the statement. Categorize:\n1. "${u.name}"`));
        const o = out[0] || {};
        let cat = normCat(o.category) || u.category, conf = Math.max(0, Math.min(1, +o.confidence || 0));
        // A web answer that contradicts both the first guess and the bank's own category stays unsure, for review.
        const PRIM = ["FOOD_AND_DRINK", "GENERAL_MERCHANDISE", "TRANSPORTATION", "TRAVEL", "ENTERTAINMENT", "GENERAL_SERVICES", "RENT_AND_UTILITIES", "MEDICAL", "PERSONAL_CARE", "HOME_IMPROVEMENT", "BANK_FEES", "GOVERNMENT_AND_NON_PROFIT"];
        const prim = PRIM.find(p => (u.bank || "").startsWith(p));
        const bankCat = prim ? plaidToCat(prim, u.bank) : null;
        if (cat !== u.category && cat !== bankCat) conf = Math.min(conf, 0.6);
        await env.DB.prepare("UPDATE merchant_labels SET category=?, confidence=?, source='ai+web', note=?, at=? WHERE key=?")
          .bind(cat, conf, String(o.what || u.note || "").slice(0, 120), now, u.key).run();
        log.push(`looked up ${u.name}`);
      } catch (e) { log.push(`lookup ${u.name} failed: ${e.message}`); break; }
    }
  }
  const left = todo.length;
  if (left) log.push(`${left} merchants still to label`);
  return log;
}

/* ---------------- transfer matching ----------------
   An outflow from one of your accounts and an equal inflow into another within 5 days is a transfer,
   whatever the bank called it. Brokerage cash moves (Plaid investment transactions) and manual-asset
   deposits count as accounts too. A transfer with no partner went to or came from an account the
   dashboard doesn't track, which does change net worth. */
const XFER_KINDS = new Set(["transfer", "saving", "other_in", "p2p"]);
function matchTransfers(bankTx, invCash, manualDeps, acctName) {
  const pool = [
    ...invCash.map(x => ({ id: x.id, acct: x.account_id, date: x.date, out: x.amount, src: "inv" })),
    ...manualDeps.map(x => ({ id: x.id, acct: x.acct, date: x.date, out: -x.amount, src: "manual" })),
  ];
  const cand = bankTx.filter(t => !t.pending && XFER_KINDS.has(t.k)).map(t => ({ id: t.id, acct: t.account_id, date: t.date, out: t.amount, src: "bank", t }));
  const all = [...cand, ...pool];
  const used = new Set(), partner = {};
  const days = (a, b) => Math.abs(Date.parse(a) - Date.parse(b)) / 864e5;
  // Score every possible pair, then take the best pairs first (not whichever row comes first in the list).
  // A payment to a person (Zelle/Venmo/Cash App to a name) only pairs with a brokerage deposit as a last resort.
  const personish = x => x.src === "bank" && /zelle|venmo|cash ?app|apple cash/i.test(((x.t && (x.t.merchant || "")) || "") + " " + ((x.t && x.t.name) || ""));
  const pairs = [];
  for (const a of cand) for (const b of all) {
    if (b.id === a.id || b.acct === a.acct || Math.abs(a.out + b.out) > 0.01) continue;
    if (b.src === "bank" && b.id < a.id) continue;   // each bank-bank pair once
    const d = days(a.date, b.date); if (d > 5) continue;
    pairs.push({ a, b, score: d + (personish(a) && b.src !== "bank" ? 10 : 0) + (b.src === "bank" && personish(b) && a.src !== "bank" ? 10 : 0) });
  }
  pairs.sort((x, y) => x.score - y.score);
  for (const { a, b } of pairs) {
    if (used.has(a.id) || used.has(b.id)) continue;
    used.add(a.id); used.add(b.id);
    partner[a.id] = { name: acctName(b.acct), src: b.src };
    if (b.src === "bank") partner[b.id] = { name: acctName(a.acct), src: "bank" };
  }
  return partner;
}

/* ---------------- checksum ----------------
   Rebuild net worth at each month-end from raw data, independently of the categories:
     bank & card balances  = today's balance walked back through every posted transaction
     brokerage cash        = today's cash walked back through every Plaid investment transaction
     investments           = the daily holdings value from the performance calculation
     manual assets         = deposits made by that date plus the APY estimate
   Then check: change in net worth = earned − spent + market gains + money moved to/from untracked accounts.
   Anything left over is listed as the difference, so a mislabeled transaction shows up as a gap. */
async function reconcile(env, accounts, rows, ledger, bankIds, base, today) {
  const skip = await passThroughIds(env);
  const inv = (await env.DB.prepare("SELECT account_id a, date d, amount x FROM inv_txns WHERE date>=?").bind(historyStart()).all()).results.filter(x => !skip.has(x.a));
  const ym = today.slice(0, 7);
  const months = []; for (let m = ym, i = 0; i < 24; i++, m = addMonths(m, -1)) months.push(m);
  const ends = months.map(m => m === ym ? today : lastDay(m));
  const starts = months.map(m => lastDay(addMonths(m, -1)));
  const pts = [...new Set([...ends, ...starts])].sort();
  // bank & cards
  const bankNow = {}; accounts.filter(a => bankIds[a.id] != null).forEach(a => bankNow[a.id] = a.balance);
  const bankAt = d => { let s = 0; for (const id in bankNow) s += bankNow[id]; for (const r of ledger) if (!r.p && !r.funded && r.d > d) s += r.a; return s; };
  // brokerage cash
  const cashNow = {}; rows.filter(r => r.t === "CASH" && !skip.has(r.a)).forEach(r => cashNow[r.a] = (cashNow[r.a] || 0) + r.val);
  // accounts with trades but no cash today (e.g. a crypto account that sold everything and moved the cash out)
  const invAccts = new Set(accounts.filter(x => x.grp !== "Cash" && x.grp !== "Credit cards").map(x => x.id));
  for (const x of inv) if (cashNow[x.a] == null && invAccts.has(x.a)) cashNow[x.a] = 0;
  const cashAt = d => { let s = 0; for (const a in cashNow) s += cashNow[a]; for (const x of inv) if (x.d > d && cashNow[x.a] != null) s += x.x; return s; };
  // investments (securities) and market gains from the performance arrays
  const idxAt = d => { let i = -1; for (let j = 0; j < base.dates.length && base.dates[j] <= d; j++) i = j; return i; };
  const secAt = d => { const i = idxAt(d); return i < 0 ? 0 : base.port.val[i]; };
  const gainAt = d => { const i = idxAt(d); return i < 0 ? 0 : base.port.gain[i]; };
  // manual assets
  const man = accounts.filter(a => a.meta && a.meta.deposits);
  const manAt = (d, withAccrual = true) => man.reduce((s, a) => s + a.meta.deposits.reduce((t, [amt, dd]) => {
    if (dd > d) return t; const days = (Date.parse(d) - Date.parse(dd)) / 864e5;
    return t + amt + (withAccrual ? amt * (Math.pow(1 + (a.meta.apy || 0), days / 365) - 1) : 0); }, 0), 0);
  const nw = {}; for (const d of pts) nw[d] = { bank: bankAt(d), cash: cashAt(d), sec: secAt(d), manual: manAt(d) };
  const tot = d => nw[d].bank + nw[d].cash + nw[d].sec + nw[d].manual;
  const out = months.map((m, i) => {
    const a = starts[i], b = ends[i];
    const rs = ledger.filter(r => r.d > a && r.d <= b && !r.p);
    const earned = rs.filter(r => r.k === "income" || r.k === "other_in").reduce((s, r) => s - r.a, 0);
    const spent = rs.filter(r => ["spend", "refund", "rent", "p2p", "spend_est"].includes(r.k)).reduce((s, r) => s + r.a, 0);
    const untracked = rs.filter(r => r.untracked).reduce((s, r) => s - r.a, 0);
    const markets = gainAt(b) - gainAt(a);
    const accrual = (manAt(b) - manAt(b, false)) - (manAt(a) - manAt(a, false));
    const change = tot(b) - tot(a);
    const explained = earned - spent + untracked + markets + accrual;
    return { m, from: a, to: b, start: Math.round(tot(a)), end: Math.round(tot(b)), change: Math.round(change), earned: Math.round(earned), spent: Math.round(spent),
      untracked: Math.round(untracked), markets: Math.round(markets), accrual: Math.round(accrual), diff: Math.round(change - explained),
      parts: Object.fromEntries(Object.entries(nw[b]).map(([k, v]) => [k, Math.round(v - nw[a][k])])) };
  });
  const untrackedList = ledger.filter(r => r.untracked).sort((x, y) => Math.abs(y.a) - Math.abs(x.a)).slice(0, 25).map(r => ({ d: r.d, m: r.m, a: r.a, k: r.k }));
  // today's rebuilt pieces, side by side with the live account values, so a gap can be traced to its source
  const skipVal = accounts.filter(a => skip.has(a.id)).reduce((s, a) => s + a.balance, 0);
  const liveSec = rows.filter(r => r.t !== "CASH" && !skip.has(r.a)).reduce((s, r) => s + r.val, 0);
  const todayParts = { rebuilt: nw[today] ? Object.fromEntries(Object.entries(nw[today]).map(([k, v]) => [k, Math.round(v)])) : null,
    live: { bank: Math.round(Object.values(bankNow).reduce((s, v) => s + v, 0)), cash: Math.round(Object.values(cashNow).reduce((s, v) => s + v, 0)), sec: Math.round(liveSec), manual: Math.round(manAt(today, false)), passThrough: Math.round(skipVal) },
    perSec: rows.filter(r => r.t !== "CASH").map(r => ({ t: r.t, acct: r.a, val: Math.round(r.val) })) };
  return { months: out, rebuiltToday: Math.round(tot(today)), untrackedList, todayParts };
}
const addMonths = (ym, n) => { let y = +ym.slice(0, 4), m = +ym.slice(5, 7) - 1 + n; y += Math.floor(m / 12); m = ((m % 12) + 12) % 12; return y + "-" + String(m + 1).padStart(2, "0"); };
const lastDay = ym => new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(5, 7), 0)).toISOString().slice(0, 10);

/* ---------------- CSV import ----------------
   For history a bank won't share through Plaid (Capital One keeps it to 90 days). Reads a bank's
   "download transactions" CSV, adds only rows older than what Plaid already has for that account,
   and is safe to re-run (each row gets a stable id). Files that cover several cards are
   routed to the right one by the card number column. */
function parseCsv(text) {
  const rows = []; let row = [], f = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
    else if (c === '"') q = true;
    else if (c === ",") { row.push(f); f = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && text[i + 1] === "\n") i++; row.push(f); f = ""; if (row.some(x => x.trim())) rows.push(row); row = []; }
    else f += c;
  }
  row.push(f); if (row.some(x => x.trim())) rows.push(row);
  return rows;
}
function csvDate(s) {
  s = String(s || "").trim();
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s); if (m) return `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{2,4})/.exec(s); if (m) return `${m[3].length === 2 ? "20" + m[3] : m[3]}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}`;
  return null;
}
const num = s => { const v = parseFloat(String(s || "").replace(/[$,\s]/g, "").replace(/^\((.*)\)$/, "-$1")); return isNaN(v) ? null : v; };
const C1CAT = { "dining": ["FOOD_AND_DRINK", "FOOD_AND_DRINK_RESTAURANT"], "grocery": ["FOOD_AND_DRINK", "FOOD_AND_DRINK_GROCERIES"],
  "merchandise": ["GENERAL_MERCHANDISE", ""], "gas/automotive": ["TRANSPORTATION", "TRANSPORTATION_GAS"], "airfare": ["TRAVEL", "TRAVEL_FLIGHTS"],
  "lodging": ["TRAVEL", "TRAVEL_LODGING"], "other travel": ["TRAVEL", ""], "car rental": ["TRAVEL", "TRAVEL_RENTAL_CARS"], "entertainment": ["ENTERTAINMENT", ""],
  "health care": ["MEDICAL", ""], "phone/cable": ["RENT_AND_UTILITIES", "RENT_AND_UTILITIES_TELEPHONE"], "internet": ["RENT_AND_UTILITIES", "RENT_AND_UTILITIES_INTERNET_AND_CABLE"],
  "utilities": ["RENT_AND_UTILITIES", ""], "insurance": ["GENERAL_SERVICES", "GENERAL_SERVICES_INSURANCE"], "professional services": ["GENERAL_SERVICES", ""],
  "other services": ["GENERAL_SERVICES", ""], "fee/interest charge": ["BANK_FEES", ""], "other": ["OTHER", ""] };

async function importCsv(req, env) {
  const { account_id, csv, flip } = await req.json();
  if (!csv || csv.length > 3e6) return json({ error: "Empty or too large file" }, 400);
  const accts = (await env.DB.prepare("SELECT id,mask,type,name,institution FROM accounts WHERE source='plaid' AND type IN ('depository','credit')").all()).results;
  const target = accts.find(a => a.id === account_id); if (!target) return json({ error: "Pick an account" }, 400);
  const rows = parseCsv(csv); if (rows.length < 2) return json({ error: "No rows found" }, 400);
  const H = rows[0].map(h => h.trim().toLowerCase());
  const col = (...names) => H.findIndex(h => names.includes(h));
  const iDate = col("transaction date", "date", "trans. date", "trans date"), iPost = col("posted date", "post date", "posting date");
  const iDesc = col("description", "merchant", "payee", "name", "details"), iDebit = col("debit", "withdrawal", "withdrawals"),
    iCredit = col("credit", "deposit", "deposits"), iAmt = col("amount"), iCat = col("category"), iCard = col("card no.", "card number", "card");
  if ((iDate < 0 && iPost < 0) || iDesc < 0 || (iAmt < 0 && iDebit < 0)) return json({ error: `Couldn't find date, description and amount columns (found: ${rows[0].join(", ")})` }, 400);
  // what Plaid already has, per account
  const first = {};
  for (const r of (await env.DB.prepare("SELECT account_id a, MIN(date) d FROM txns WHERE id NOT LIKE 'csv-%' GROUP BY account_id").all()).results) first[r.a] = r.d;
  const seen = {}, st = []; let added = 0, skipped = 0, rerouted = 0, bad = 0;
  for (const r of rows.slice(1)) {
    const date = csvDate(r[iDate >= 0 ? iDate : iPost]); const desc = (r[iDesc] || "").trim();
    let amount;
    if (iDebit >= 0 || iCredit >= 0) { const d = num(r[iDebit]), c = num(r[iCredit]); amount = d ? Math.abs(d) : c ? -Math.abs(c) : null; }
    else { const a = num(r[iAmt]); amount = a == null ? null : (flip ? a : -a); }   // most exports: negative = money out
    if (!date || !desc || amount == null) { bad++; continue; }
    // Capital One puts several cards in one file: route by last 4 digits.
    let acct = target;
    if (iCard >= 0) { const m4 = String(r[iCard] || "").replace(/\D/g, "").slice(-4); const other = accts.find(a => a.mask === m4); if (other) { if (other.id !== target.id) rerouted++; acct = other; } }
    if (first[acct.id] && date >= first[acct.id]) { skipped++; continue; }
    const k = `${acct.id}|${date}|${amount.toFixed(2)}|${desc.toLowerCase()}`; seen[k] = (seen[k] || 0) + 1;
    const id = "csv-" + (await sha(k + "|" + seen[k]));
    let [cat, det] = C1CAT[String(r[iCat] || "").trim().toLowerCase()] || ["OTHER", ""];
    if (amount < 0 && /payment|autopay|thank you/i.test(desc)) { cat = "LOAN_PAYMENTS"; det = "LOAN_PAYMENTS_CREDIT_CARD_PAYMENT"; }
    st.push(env.DB.prepare("INSERT OR IGNORE INTO txns(id,account_id,date,name,merchant,amount,cat,detail,pending) VALUES(?,?,?,?,NULL,?,?,?,0)").bind(id, acct.id, date, desc.slice(0, 120), amount, cat, det));
    added++;
  }
  for (let i = 0; i < st.length; i += 400) await env.DB.batch(st.slice(i, i + 400));
  await buildDash(env);
  return json({ ok: true, added, skipped, rerouted, bad });
}

/* ---------------- manual assets ---------------- */
async function saveManual(req, env) {
  const b = await req.json();
  if (b.delete) { await env.DB.prepare("DELETE FROM accounts WHERE id=? AND source='manual'").bind(b.id).run(); await buildDash(env); return json({ ok: true }); }
  const id = b.id || "manual-" + crypto.randomUUID().slice(0, 8);
  const deposits = (b.deposits || []).filter(d => d[0] && /^\d{4}-\d\d-\d\d$/.test(d[1]));
  const meta = { deposits, apy: +b.apy || 0 };
  const bal = deposits.reduce((s, d) => s + +d[0], 0);
  await env.DB.prepare(`INSERT INTO accounts(id,source,item_id,name,mask,grp,type,subtype,institution,balance,asof,note,meta) VALUES(?, 'manual', NULL, ?, '', ?, 'manual', '', 'Manual', ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET name=excluded.name, grp=excluded.grp, balance=excluded.balance, asof=excluded.asof, note=excluded.note, meta=excluded.meta`)
    .bind(id, String(b.name || "Manual asset").slice(0, 80), b.grp || "Manual", bal, new Date().toISOString(), String(b.note || "").slice(0, 200), JSON.stringify(meta)).run();
  await buildDash(env);
  return json({ ok: true, id });
}
