# Finance dashboard

Your net worth, spending and investments on one private page. It connects to your banks and brokerages through Plaid, runs on your own Cloudflare account, and only you can sign in.

![Net worth tab](docs/net-worth.png)

*Every screenshot here shows a made-up person's finances.*

**[Set it up](#setup)** · [What it costs](#what-it-costs) · [Privacy](#privacy-and-security)

**Want to look first?** With [Node.js](https://nodejs.org) 22.19 or newer, this runs it on your computer with a made-up person's finances. No accounts or keys needed.

```
git clone https://github.com/obattisha/finance-dashboard
cd finance-dashboard
npm install
npm run demo
```

## What it does

### See where each month's change came from
What you earned, spent and kept, and what the markets did. A checksum underneath rebuilds your net worth from raw transactions, so mistakes show up.

<img src="docs/monthly-change.png" width="700" alt="Net worth change by month">

### Track spending by category
By day, week, month or year. Transfers between your own accounts don't count as spending.

<img src="docs/spending.png" width="700" alt="Spending by week and category">

### Let AI sort your transactions
Each merchant gets a category automatically. Change one and every transaction from that merchant follows.

<img src="docs/ai-categories.png" width="700" alt="Transactions labeled by AI">

### Set budgets
The marker shows where you'd be if you spent evenly through the month.

<img src="docs/budgets.png" width="700" alt="Monthly budgets">

### Watch your savings rate

<img src="docs/savings.png" width="700" alt="Savings by month">

### Compare your investments with the market
Adding money doesn't count as a gain, so the comparison with the S&P 500 is fair.

<img src="docs/investments.png" width="700" alt="Investment return compared with indexes">

### Know what a normal day looks like
How much your investments usually move, and whether today is unusual.

<img src="docs/daily-swings.png" width="700" alt="Daily ups and downs">

### Hide the numbers
Private mode swaps dollar amounts for percentages when someone can see your screen.

<img src="docs/private-mode.png" width="700" alt="Private mode">

## What it costs

| Service | What it does | Cost |
|---|---|---|
| [Cloudflare](https://dash.cloudflare.com/sign-up) | Runs the site, database and AI | Free plan |
| [Plaid](https://dashboard.plaid.com/signup) | Connects your banks | Free Trial plan, up to 10 logins, US and Canada |
| [Tiingo](https://www.tiingo.com) | Stock, fund and crypto prices | Free |
| [Tavily](https://app.tavily.com) (optional) | Looks up merchants the AI doesn't recognize | Free |

So it should cost nothing. The original has run on Cloudflare's free plan without paying.

The free plan does have limits. The database has a daily cap, which you could hit in the first few days while history loads. If you do, it stops updating until midnight UTC, then carries on. This also uses more computing per request than the free plan officially allows. Cloudflare has tolerated that so far, but it isn't guaranteed. If you keep getting "Worker exceeded resource limits", the $5/month Workers Paid plan fixes it.

## Setup

### 1. Get your keys

**Plaid** (do this first, since it has an approval step)
1. [Sign up](https://dashboard.plaid.com/signup) and verify your email.
2. Apply for the [Trial plan](https://dashboard.plaid.com/trial-plan). Say it's a personal project for your own accounts.
3. Once approved, open [Developers > Keys](https://dashboard.plaid.com/developers/keys) and copy the **client_id** and the **Production** secret. The Sandbox secret won't work with real banks.

**Tiingo:** sign up, then copy your token from the [API token page](https://www.tiingo.com/account/api/token).

**Tavily** (optional): sign up and copy the key from the [home page](https://app.tavily.com).

You'll also need two things of your own:
- **A sign-in password**, at least 12 characters. Make it long and unique, because it's what protects your data.
- **An encryption key**, at least 32 random characters. A password manager can make one. **Save a copy.** If you lose it, you have to link every bank again. (The terminal setup below makes this one for you.)

### 2. Put it online

Pick one.

**A. One click, no terminal**

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/obattisha/finance-dashboard)

Cloudflare copies this project to your GitHub, creates the database and asks for your keys. If it makes the copy public, that's fine: your keys and data are never in it.

**B. Terminal**

```
git clone https://github.com/obattisha/finance-dashboard
cd finance-dashboard
npm install
npm run setup
```

It signs you in to Cloudflare, deploys, and asks for each key. If it asks about a database, choose to create a new one. Run it again any time to change a key.

**C. Have an AI walk you through it**

Open the cloned folder in [Claude Code](https://claude.com/claude-code) and say:

> Read docs/setup-with-ai.md and help me set this up.

Type your keys into the setup script yourself. Don't paste them into the chat.

### 3. Link your accounts

Open your new `workers.dev` address on a computer (bank sign-in pop-ups are less reliable on phones), sign in, and go to **Connections**.

- **Link a brokerage** for investment accounts, **Link a bank or credit card** for everything else.
- **You get 10 logins on Plaid's free plan, ever.** Removing one doesn't give it back, and relinking a bank uses another. "Reconnect" doesn't.
- Price history fills in over the first few updates, so charts may look thin for a few hours. If you've traded more than about 50 different tickers, it can take most of a day.

## The AI parts

**Sorting your spending.** This works without any setup. A small model on Cloudflare labels each merchant once, so "SQ *BLUE DOOR 0412" becomes Restaurants & coffee. If you add a Tavily key, it searches the web for merchants it isn't sure about. Anything still uncertain is marked "AI · unsure". When you change a category yourself, your choice always wins.

**Changing the app.** This was built by asking Claude for features, and you can do the same:
- **Claude Code:** open the folder and ask, for example, "read docs/setup-with-ai.md, then add a chart of my savings rate". `npm run demo` and `npm test` use made-up data, so it can check its work without seeing yours. Then run `npm run deploy`.
- **Claude app:** add Cloudflare's connector (`https://mcp.cloudflare.com/mcp`) and ask Claude to update your `finance-dashboard` Worker. This gives Claude access to your Cloudflare account, which includes the database holding your financial data.

## Optional settings

In the Cloudflare dashboard, open your Worker, then Settings, then Variables and Secrets.

| Name | What it's for |
|---|---|
| `TAVILY_KEY` | Web lookups for merchants the AI doesn't recognize |
| `HOME_REGION` | Where you live, such as `Chicago`, so the AI recognizes local places |
| `PLAID_COUNTRY_CODES` | `US` by default. Use `US,CA` to add Canadian banks |
| `PASS_THROUGH_INSTITUTIONS` | Stock-plan accounts where shares are sold as soon as they vest, such as `E*TRADE`. Leaves them out of performance and monthly history so the proceeds aren't counted twice |
| `SESSION_SECRET` | A separate key for signing sessions. Not needed |

## Privacy and security

- Your data sits in a database in your own Cloudflare account. The author of this project never sees it.
- You enter bank passwords on Plaid's or your bank's screens. This app never receives them.
- The app only reads from Plaid. It has no code that can move money.
- Bank connection tokens are encrypted. Transactions and balances are not encrypted beyond what Cloudflare does by default, so protect your Cloudflare account with two-factor sign-in.
- What leaves your account: Tiingo gets your ticker symbols. Cloudflare's AI gets merchant names, card statement text, the bank's category and a typical amount. Tavily, if you use it, gets merchant names and statement text.
- Private mode hides dollar amounts on screen only. They're still in the page's data.
- Sign-in locks for 15 minutes after 8 wrong passwords. For a second layer, put [Cloudflare Access](https://developers.cloudflare.com/cloudflare-one/) in front.

This is a hobby project, provided as is, and it isn't financial advice. Check important numbers against your bank.

## If something goes wrong

| What you see | What to do |
|---|---|
| "Almost there" page | A key is missing or too short. The page says which one |
| `INVALID_API_KEYS` when linking | You probably used Plaid's Sandbox secret. Copy the Production one |
| "Worker exceeded resource limits" | Try again later. If it keeps happening, upgrade to Workers Paid ($5/month) and deploy again |
| An email saying the D1 daily limit was exceeded | Wait. It resets at midnight UTC and your data is safe |
| No prices | Check `TIINGO_KEY`, then the log at the bottom of Connections |
| A bank says "Needs sign-in" | Press Reconnect on the Connections tab |
| A card only goes back 90 days | Some banks limit this. Import older transactions from a CSV on the Connections tab |
| Rent isn't recognized | In Spending, find the payment and set its category to Rent |

## Updating

If you used the terminal: `git pull`, `npm install`, `npm run deploy`. Your data and keys stay put.

## License

[MIT](LICENSE)
