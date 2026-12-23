// Interactive setup: signs in to Cloudflare, deploys, and stores your keys as encrypted secrets.
// Keys go straight to Cloudflare. Nothing is written to disk. Safe to run again to change a key.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";

let hide = false;
const out = new Writable({ write(chunk, enc, cb) { if (!hide) process.stdout.write(chunk, enc); cb(); } });
const rl = createInterface({ input: process.stdin, output: out, terminal: process.stdin.isTTY });
const bin = process.platform === "win32" ? "npx.cmd" : "npx";
const wr = (args, opt = {}) => spawnSync(bin, ["wrangler", ...args], { encoding: "utf8", shell: process.platform === "win32", ...opt });
const die = m => { console.error("\n" + m); process.exit(1); };

async function ask(label, { min = 1, optional = false } = {}) {
  for (;;) {
    process.stdout.write(`${label}: `);
    hide = true;
    const v = (await rl.question("")).trim();
    hide = false;
    process.stdout.write(v ? "(received)\n" : "(blank)\n");
    if (!v && optional) return null;
    if (v.length >= min) return v;
    console.log(`  Needs at least ${min} character${min > 1 ? "s" : ""}.`);
  }
}

console.log("\nFinance dashboard setup\n");
const who = wr(["whoami"]);
if (who.status !== 0 || /not authenticated/i.test(who.stdout + who.stderr)) {
  console.log("Opening Cloudflare sign-in in your browser...");
  if (wr(["login"], { stdio: "inherit" }).status !== 0) die("Cloudflare sign-in didn't finish. Run npm run setup again.");
}

console.log("Deploying (this also creates your database)...\n");
if (wr(["deploy"], { stdio: "inherit" }).status !== 0) die("Deploy failed. The message above says why; fix it and run npm run setup again.");

const list = wr(["secret", "list", "--format", "json"]);
if (list.status !== 0) die("Deployed, but couldn't read the secret list, so no keys were changed:\n" + list.stderr);
let have;
try { have = new Set(JSON.parse(list.stdout.slice(list.stdout.indexOf("["))).map(s => s.name)); }
catch { die("Deployed, but couldn't read the secret list, so no keys were changed."); }

console.log("\nPaste each key and press Enter. What you type stays hidden." + (have.size ? " Leave blank to keep the current value." : "") + "\n");
const secrets = {};
const need = async (name, label, opt = {}) => {
  const v = await ask(label + (have.has(name) ? " (already set)" : opt.optional ? " (optional)" : ""), { ...opt, optional: opt.optional || have.has(name) });
  if (v) secrets[name] = v;
};
await need("DASH_PASSWORD", "Choose a sign-in password, 12+ characters", { min: 12 });
await need("PLAID_CLIENT_ID", "Plaid client_id");
await need("PLAID_SECRET", "Plaid Production secret");
await need("TIINGO_KEY", "Tiingo API token");
await need("TAVILY_KEY", "Tavily API key", { optional: true });
rl.close();

// Never replaced once set: bank connections already saved can only be read with the original key.
if (!have.has("ENC_KEY")) secrets.ENC_KEY = randomBytes(32).toString("base64");

if (Object.keys(secrets).length) {
  const put = wr(["secret", "bulk"], { input: JSON.stringify(secrets), stdio: ["pipe", "inherit", "inherit"] });
  if (put.status !== 0) die("Saving the keys failed. Run npm run setup again.");
}
if (secrets.ENC_KEY) console.log(`\nSave this encryption key in your password manager. It won't be shown again:\n\n  ${secrets.ENC_KEY}\n`);
console.log("Done. Open the workers.dev address printed above, sign in, and link accounts from the Connections tab.");
