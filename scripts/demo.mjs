// Runs the dashboard on your computer with a made-up person's finances. No accounts or keys needed.
import { start, client, linkEverything, PASSWORD } from "../test/fake.mjs";
const mf = start({ port: +(process.env.PORT || 8787) });
const { call } = await client(mf);
await linkEverything(call);
await call("/api/budgets", { Groceries: 350, "Restaurants & coffee": 120, Shopping: 150, "Sports & fitness": 100, "Utilities & phone": 110 });
console.log(`\nDemo running with fake data.\n  Open      http://localhost:${process.env.PORT || 8787}\n  Password  ${PASSWORD}\n\nPress Ctrl+C to stop.`);
