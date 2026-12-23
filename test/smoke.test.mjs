import { test, after } from "node:test";
import assert from "node:assert/strict";
import { start, client, linkEverything, calls } from "./fake.mjs";

const mf = start();
after(() => mf.dispose());

test("refuses to run without a real password and encryption key", async () => {
  const bare = start({ secrets: { DASH_PASSWORD: "", ENC_KEY: "" } });
  try {
    const r = await bare.dispatchFetch("http://localhost/api/data");
    const t = await r.text();
    assert.equal(r.status, 503); assert.match(t, /DASH_PASSWORD/); assert.match(t, /ENC_KEY/);
  } finally { await bare.dispose(); }
});

test("needs a sign-in", async () => {
  assert.equal((await mf.dispatchFetch("http://localhost/api/data")).status, 401);
  assert.equal((await mf.dispatchFetch("http://localhost/api/data", { headers: { cookie: "fs=v1.9999999999999.forged" } })).status, 401);
  const { login } = await client(mf, "wrong password here");
  assert.equal(login.headers.get("set-cookie"), null);
});

test("empty dashboard loads, then linked accounts fill it", async () => {
  const { call } = await client(mf);
  const empty = await (await call("/api/data")).json();
  assert.equal(empty.totals.net, 0);

  await linkEverything(call);
  const d = await (await call("/api/data")).json();
  assert.equal(d.accounts.length, 5);
  assert.ok(d.totals.net > 30000);
  assert.ok(d.perf.table.length && d.perf.bench.SPY, "performance compared with the S&P 500");
  assert.ok(d.spending.ledger.some(r => r[4] === "Sports & fitness" && r[9] === "ai"), "AI labels applied");
  assert.ok(d.recon.months.length, "monthly net worth rebuilt");
  assert.ok(!JSON.stringify(d).includes("access-"), "bank tokens never reach the page");

  const db = await mf.getD1Database("DB", "app");
  const { results } = await db.prepare("SELECT token FROM items").all();
  assert.equal(results.length, 2);
  assert.ok(results.every(r => !r.token.includes("access-")), "bank tokens are encrypted");
});

test("manual assets, budgets and category changes save", async () => {
  const { call } = await client(mf);
  assert.ok((await (await call("/api/manual", { name: "Car", deposits: [[9000, "2026-01-15"]], apy: 0 })).json()).ok);
  assert.ok((await (await call("/api/budgets", { Groceries: 400 })).json()).ok);
  assert.ok((await (await call("/api/catmap", { "fern and co": "Home" })).json()).ok);
  const d = await (await call("/api/data")).json();
  assert.ok(d.accounts.some(a => a.name === "Car" && a.balance === 9000));
  assert.equal(d.spending.budgets.Groceries, 400);
  assert.ok(d.spending.ledger.some(r => r[8] === "fern and co" && r[4] === "Home"));
});

test("scheduled update runs", async () => {
  const n = calls.length;
  const w = await mf.getWorker("app");
  await w.scheduled({ cron: "15 */2 * * *" });
  await new Promise(r => setTimeout(r, 1500));
  assert.ok(calls.length > n);
});
