// BOOT Safety delay history display sync — pure logic test, no DOM/orders.
// Run: node test/boot-delay-history-test.mjs
import { createRequire } from "node:module";
const { computeDisplay } = createRequire(import.meta.url)("../boot-delay-history.js");
let pass = 0, fail = 0;
const check = (n, c) => { c ? pass++ : fail++; console.log((c ? "PASS " : "FAIL ") + n); };
const cfg = (mins, enabled = true, schedule) => [{ name: "BOT SAFETY ACTIVE", defaultDelayMinutes: mins, delaysEnabled: enabled, schedule }];
const sched = (m) => Object.fromEntries(["views","likes","comments","shares","reposts","saves"].map(k =>
  [k, { enabled: true, delayMinutes: k === "views" ? 0 : m }]));

let d = computeDisplay(cfg(5, true, sched(5)));
check("5 min set -> history label 5 min delay", d && d.label === "5 min delay" && d.perMetric.likes === 5);
d = computeDisplay(cfg(10, true, sched(10)));
check("change to 10 -> label 10 min delay", d && d.label === "10 min delay" && d.perMetric.likes === 10);
check("delays off -> null (history se gayab)", computeDisplay(cfg(5, false, sched(5))) === null);
check("config removed -> null", computeDisplay([]) === null && computeDisplay(null) === null);
check("0 delay -> null", computeDisplay(cfg(0, true, sched(0))) === null);
d = computeDisplay(cfg(5, true, { likes: { enabled: true, delayMinutes: 7 }, comments: { enabled: false, delayMinutes: 5 } }));
check("per-metric: likes 7, comments off=0, baaki default 5",
  d && d.perMetric.likes === 7 && d.perMetric.comments === 0 && d.perMetric.shares === 5 && d.label.includes("likes 7 min"));
check("views kabhi delay mein nahi", d && !("views" in d.perMetric));
check("doosri config ignore", computeDisplay([{ name: "OTHER", defaultDelayMinutes: 9, delaysEnabled: true, schedule: sched(9) }]) === null);
// Owner 2026-12-25: slot breakdown cells mein delay text NAHI, DUE time
// bas show ho. Source mein slot-badge text / DUE-hide assignment nahi hona
// chahiye; banner + history-list chip wala display rehta hai.
import { readFileSync } from "node:fs";
const src = readFileSync(new URL("../boot-delay-history.js", import.meta.url), "utf8");
check("slot cell delay text source mein nahi", !src.includes("delay ke baad aayega"));
check("DUE line hide assignment nahi", !/bootDelayHidden\s*=\s*"1"/.test(src));
check("leftover slot badge cleanup hai", src.includes('table .boot-delay-sync'));
check("banner + list chip display rehta hai", src.includes("boot-delay-sync-banner") && src.includes('a[href^="/history/"]'));
console.log(`\n${pass}/${pass + fail} PASS`);
process.exit(fail ? 1 : 0);
