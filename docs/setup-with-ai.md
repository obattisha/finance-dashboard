# Setting up or changing the dashboard with an AI assistant

Notes for you and the assistant you're working with. The project is a single-user finance site: one Cloudflare Worker, one D1 database, no framework and no build step.

## Setup

1. Run `npm install`. `npm run demo` shows the site with made-up data.
2. Get the keys listed in the README under "Get your keys". Plaid's Trial plan needs approval, so start there.
3. The account owner runs `npm run setup` in their own terminal. It asks for each key and hides what's typed.
4. Open the `workers.dev` address it prints and link accounts from Connections.

Things to be careful with:
- Keys and passwords belong only in `npm run setup` or the Cloudflare dashboard, not in a chat or a file.
- Don't replace an existing `ENC_KEY`. Saved bank connections become unreadable.
- Plaid's Trial plan allows 10 logins in total, and removing one doesn't free a slot. Relinking uses one. Reconnecting doesn't.
- The live database holds real finances. Use the demo data for development.

## Where things are

- `src/worker.js`: routes, sign-in, Plaid sync, prices, categories, performance, monthly reconciliation
- `src/app.html`: the whole dashboard, with plain JS and hand-drawn SVG charts
- `src/link.html`, `src/login.html`: Plaid Link and sign-in pages
- `src/schema.js`: tables, created automatically when the Worker starts. New statements go here and must be safe to re-run
- `test/fake.mjs`: fake Plaid, Tiingo and AI behind both the demo and the tests

## How it works

- `runUpdate` (on a schedule) syncs the stalest bank logins, refreshes prices, labels new merchants, then calls `buildDash`.
- `buildDash` computes everything the page shows and saves it in the `kv` table as `dash`. `/api/data` returns that.
- Daily history is cached as `histcache`. Raise `CACHE_V` after changing how `computePerfBase` works.
- Amounts follow Plaid: positive is money out, negative is money in.
- Category order: the user's choice, then fixed rules, then the AI label, then Plaid's category.
- `reconcile` rebuilds net worth from raw data without using categories. If a change makes its monthly gaps grow, the change is probably wrong.

## Making changes

- In `app.html`, show the user's amounts with `money`, `smoney`, `mv` or `smv`, not `usd`, so Private mode keeps hiding them. Escape text with `esc`.
- Check with `npm test` and `npm run demo`, then `npm run deploy`.
- Don't commit real account data, screenshots of real data, or `.dev.vars`.
