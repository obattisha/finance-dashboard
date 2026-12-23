// Every statement is safe to run again. The Worker runs these once each time it starts.
export const SCHEMA = [
  "CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT)",
  "CREATE TABLE IF NOT EXISTS items (item_id TEXT PRIMARY KEY, kind TEXT, institution TEXT, token TEXT, cursor TEXT, updated TEXT, error TEXT, created TEXT, tx_days INTEGER)",
  "CREATE TABLE IF NOT EXISTS accounts (id TEXT PRIMARY KEY, source TEXT, item_id TEXT, name TEXT, mask TEXT, grp TEXT, type TEXT, subtype TEXT, institution TEXT, balance REAL, asof TEXT, note TEXT, meta TEXT)",
  "CREATE TABLE IF NOT EXISTS holdings (account_id TEXT, ticker TEXT, qty REAL, cost REAL, inst_price REAL, inst_asof TEXT, PRIMARY KEY (account_id, ticker))",
  "CREATE TABLE IF NOT EXISTS securities (ticker TEXT PRIMARY KEY, name TEXT, kind TEXT, tiingo TEXT, hist_at TEXT)",
  "CREATE TABLE IF NOT EXISTS prices (ticker TEXT, date TEXT, close REAL, PRIMARY KEY (ticker, date))",
  "CREATE INDEX IF NOT EXISTS prices_date ON prices(date)",
  "CREATE TABLE IF NOT EXISTS quotes (ticker TEXT PRIMARY KEY, price REAL, prev_close REAL, asof TEXT)",
  "CREATE TABLE IF NOT EXISTS splits (ticker TEXT, date TEXT, factor REAL, PRIMARY KEY (ticker, date))",
  "CREATE TABLE IF NOT EXISTS snapshots (ts TEXT PRIMARY KEY, net REAL, assets REAL, debts REAL, invested REAL)",
  "CREATE TABLE IF NOT EXISTS txns (id TEXT PRIMARY KEY, account_id TEXT, date TEXT, name TEXT, merchant TEXT, amount REAL, cat TEXT, detail TEXT, pending INTEGER)",
  "CREATE INDEX IF NOT EXISTS txns_date ON txns(date)",
  "CREATE TABLE IF NOT EXISTS inv_txns (id TEXT PRIMARY KEY, account_id TEXT, date TEXT, ticker TEXT, type TEXT, subtype TEXT, qty REAL, amount REAL, price REAL, name TEXT)",
  "CREATE INDEX IF NOT EXISTS inv_txns_date ON inv_txns(date)",
  "CREATE TABLE IF NOT EXISTS merchant_labels (key TEXT PRIMARY KEY, name TEXT, category TEXT, confidence REAL, source TEXT, note TEXT, at TEXT, raw TEXT, bank TEXT, amt REAL)",
  // Index funds used for comparisons, so they get prices even if you don't own them.
  "INSERT OR IGNORE INTO securities(ticker,name,kind,tiingo) VALUES('SPY','SPDR S&P 500 ETF','equity','spy'),('QQQ','Invesco QQQ Trust','equity','qqq'),('MAGS','Roundhill Magnificent Seven ETF','equity','mags')",
];
