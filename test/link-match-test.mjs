// A4CHAND V2 — Order History video-link search tests (ported from main panel).
// Extracts the shipped a4normLink / a4videoId / a4matchLink helpers from the
// LIVE bundle (assets/index-87071d48.js) and runs 16 cases against them, so the
// test proves what the user will actually run — not a copy of the code.
// Run: node test/link-match-test.mjs   (exit 0 = all pass)
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const bundle = readFileSync(join(root, "assets/index-87071d48.js"), "utf8");

// --- extract the three helpers verbatim from the shipped bundle ---
const start = bundle.indexOf("function a4normLink");
const end = bundle.indexOf("function Zxe()");
if (start < 0 || end < 0 || end <= start) {
  console.error("FAIL: helpers not found in bundle");
  process.exit(1);
}
const helpers = bundle.slice(start, end);
const { a4normLink, a4videoId, a4matchLink } = new Function(
  `${helpers}; return { a4normLink, a4videoId, a4matchLink };`
)();

let pass = 0, fail = 0;
function check(name, got, want) {
  if (got === want) { pass++; console.log(`  PASS ${name}`); }
  else { fail++; console.log(`  FAIL ${name}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`); }
}

console.log("link-match (16 cases):");
// 1-2: Instagram reel/post ID match across URL variants + tracking params
check("IG reel ID match (www vs bare)", a4matchLink("https://www.instagram.com/reel/DgBwQ0jsvOs/", "https://instagram.com/reel/DgBwQ0jsvOs"), true);
check("IG post ID match, tracking param stripped", a4matchLink("https://www.instagram.com/p/ABC123xyz/?igshid=abc123", "https://instagram.com/p/ABC123xyz/"), true);
// 3-5: TikTok + YouTube ID match
check("TikTok video ID match", a4matchLink("https://www.tiktok.com/@user/video/7234567890123456789", "https://www.tiktok.com/@other/video/7234567890123456789?is_from_webapp=1"), true);
check("YouTube youtu.be ID match", a4matchLink("https://youtu.be/dQw4w9WgXcQ", "https://youtu.be/dQw4w9WgXcQ?t=10"), true);
check("YouTube watch?v= matches youtu.be", a4matchLink("https://www.youtube.com/watch?v=dQw4w9WgXcQ", "https://youtu.be/dQw4w9WgXcQ"), true);
// 6: different IDs never match
check("different IG IDs do not match", a4matchLink("https://instagram.com/reel/AAAAAAAAAAA", "https://instagram.com/reel/BBBBBBBBBBB"), false);
// 7: normalized substring fallback (no scheme/www on query side)
check("normalized substring fallback", a4matchLink("instagram.com/reel/DgBwQ0jsvOs", "https://www.instagram.com/reel/DgBwQ0jsvOs/"), true);
// 8: queries under 4 chars never match
check("query <4 chars never matches", a4matchLink("abc", "https://instagram.com/reel/abc123"), false);
// 9-10: null-safe
check("null query is safe", a4matchLink(null, "https://instagram.com/reel/DgBwQ0jsvOs"), false);
check("null url is safe", a4matchLink("https://instagram.com/reel/DgBwQ0jsvOs", null), false);
// 11: case-insensitive ID match
check("case-insensitive ID match", a4matchLink("HTTPS://WWW.INSTAGRAM.COM/REEL/DgBwQ0jsvOs/", "https://instagram.com/reel/dgbwq0jsvos"), true);
// 12: domain-only query still substring-matches (len>=4)
check("domain-only query substring-matches", a4matchLink("instagram.com", "https://instagram.com/reel/xyz"), true);
// 13: unrelated links do not match
check("unrelated links do not match", a4matchLink("https://tiktok.com/@x/video/1111111111111111111", "https://instagram.com/reel/22222222222"), false);
// 14: empty query never matches
check("empty query never matches", a4matchLink("", "https://instagram.com/reel/DgBwQ0jsvOs"), false);
// 15: trailing slash vs none
check("trailing slash ignored", a4matchLink("https://instagram.com/reel/DgBwQ0jsvOs/", "https://instagram.com/reel/DgBwQ0jsvOs"), true);
// 16: IG /reels/ (plural) path extracts the same ID
check("IG /reels/ plural path", a4matchLink("https://instagram.com/reels/DgBwQ0jsvOs", "https://instagram.com/reel/DgBwQ0jsvOs"), true);

console.log("bundle wiring:");
check("History filter uses a4matchLink(n,d.videoUrl)", bundle.includes("a4matchLink(n,d.videoUrl)"), true);
check("old raw videoUrl substring filter gone", bundle.includes("d.videoUrl.toLowerCase().includes(n.toLowerCase())"), false);
check("placeholder mentions video link", bundle.includes('placeholder:"SEARCH CAMPAIGNS OR VIDEO LINK..."'), true);
check("link no-match message present", bundle.includes('"No order found on this link"'), true);
check("link no-match is conditional on http/slash", bundle.includes('n&&(n.includes("http")||n.includes("/"))?"No order found on this link":"No operations found"'), true);
check("no main-panel branding in bundle", !bundle.includes("A4CHAND Jaan ji") && !bundle.includes("money-is-everything"), true);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
