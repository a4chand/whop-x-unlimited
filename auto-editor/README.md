# A4 Auto Editor — V3 Ultra

Give a video — **upload it, or paste a YouTube / Google Drive / any video link** — tap a **template** or flip the **effect switches**, write **one text prompt**, and get an advanced automatically-edited video with **auto captions in your chosen font, color and style**. Adobe-animation style motion graphics, 3D-feel zoom, auto curves (easing), 3D cuts, glitch visuals, spread-out motion, velocity ramps, and generated sound effects. No paid APIs required. Render engine: **FFmpeg**.

Inspired by the public GitHub text-to-video editing approach (best ideas mixed together):
- **OpenMontage-style pipeline** — your prompt is parsed into an *edit plan* (shown to you before/while rendering).
- **HyperFrames / Remotion-style motion graphics** — animated big title in the first 2 seconds, eased zoom/pan/scale, word-by-word captions, transitions.
- **FFmpeg** does the actual rendering on the server; **yt-dlp** fetches link sources.

## How to use (simple)
1. **Give a video** — Step 1 has 4 tabs:
   - **Upload** a file (mp4 / mov / mkv / webm), or
   - **YouTube Link** — paste a youtube.com / youtu.be link (downloaded at max 720p, max 200MB), or
   - **Drive Link** — paste a *public* Google Drive **file** link (“Anyone with the link”; folders are not supported), or
   - **Any Video Link** — a direct public link to a video file (or a page the downloader understands).
   For links, press **Fetch Video** first (or just press Edit — the server fetches on submit).
2. **Tap a template** (one tap applies its full settings), and/or flip the **effect switches** ON/OFF — whatever is ON will be in your edit.
3. **Captions** — pick a mode and style (see below).
4. Or just write a **prompt**, e.g.
   `ultra horror, spread out, glitch, big title "7 Miles High", hard cut at 3 seconds, sound effects, captions`
5. Set duration (default 20s) and format (Vertical 9:16 default, 16:9, 1:1).
6. Click **Preview Edit Plan** to see what the editor understood, then **Edit My Video** → **Download**.

## Video sources (V3)
| Source | How it works |
|---|---|
| Upload | Multipart file upload (as before, max 500MB) |
| YouTube | `yt-dlp` binary (system install; the server also checks `tools/yt-dlp`). Format: best ≤720p mp4, max 200MB, 120s timeout |
| Google Drive | File ID is extracted from `file/d/<ID>/`, `open?id=` or `uc?id=` links; downloaded via `uc?export=download`, following Drive's confirm form when it appears. The file must be public — folder links are rejected with a clear message |
| Direct link | Node https download following redirects; URL must end in a video extension or be a page yt-dlp supports |

Safety: only http/https, **private/local IPs and localhost are blocked** (SSRF guard, re-checked on every redirect and via DNS), 200MB size cap, 120s timeout, and every download is verified with ffprobe — if it is not a real video, the job is rejected with a clean error. (`ALLOW_LOCAL_SOURCE=1` disables the guard for local testing only — never set it in production.)

## Captions (V3 — automatic, styled)
- **Modes:** Off · **Auto from Title** (the title from your prompt) · **Custom Text** (your own words) · **Speech-to-Text (Whisper API)**.
- Captions are **word-by-word animated**: the text is split into 3-word chunks that appear one at a time across the first 80% of the video — the chunk on screen is the highlighted one.
- **Font:** Auto (template picks: Horror → Serif Bold, Gaming → Mono Bold, else Sans Bold) or DejaVu Sans Bold, Liberation Sans Bold, DejaVu Serif Bold, Liberation Serif Bold, DejaVu Mono Bold.
- **Color:** White, Yellow, Cyan, Neon Green, Horror Red, Pink, Orange.
- **Style:** Bold Outline · Neon Glow · Box Background · Horror (red + bigger).
- **Size:** Medium / Large / Extra Large. **Position:** Bottom / Center.
- **Whisper:** set the server env `OPENAI_API_KEY` and Speech-to-Text mode extracts the audio (16kHz mono wav), transcribes with `whisper-1` (verbose JSON) and burns in timed chunks from the transcript. **If the key is not set, the job does not fail** — it falls back to title captions and the plan says so: “Whisper key not set — used title captions”.

## Templates (V2 — one-tap ready edits)
| Template | What it does |
|---|---|
| 👹 Ultra 3D Horror | Maximum horror: 3D zoom, RGB glitch pulses, film grain, dark vignette, flash + shake, 3D cut at 3s, whoosh + bass hit + riser |
| 🤡 Clown Horror Hook | Scary hook in first 2s, hard 3D cut at 3s, bass hit, flash + shake |
| 📱 Phone 3D Showcase | Slow 3D-feel rotate + perspective zoom, clean grade, animated product title, whoosh + hit — for phone/product videos |
| 🌌 Spread Out Reveal | Starts tight/close, then spreads out to the full wide frame on a smooth auto curve; cinematic + whoosh |
| 📺 Glitch RGB | RGB-split glitch pulses, film grain, snappy zoom, shake, whoosh + bass hit |
| 🎬 Cinematic Ultra | Cinematic grade + grain + vignette, slow cinematic-curve zoom, whoosh |
| 🎮 Gaming Rage | Fast pace, glitch hits, flash, shake, 3D cut, full SFX |
| ⚡ Velocity / Speed Ramp | Velocity edit: normal → 2x fast punch (40–70%) → normal, snappy-curve zoom, whoosh + hit |

Templates are also available via `GET /api/templates` (id, name, description, full settings), and a prompt can request one: `template glitch rgb`, or just include the template name.

## Effect switches (V2 — every switch really changes the render)
- **3D Effects** — 3D-feel zoom (`zoompan`) / showcase `rotate`.
- **Glitch / RGB Split** — `rgbashift` channel split enabled in short pulses: at the cut point and every ~2.5s.
- **Film Grain** — animated temporal noise (`noise=alls=12:allf=t`).
- **Vignette + Dark** — `vignette` + dark edges (horror mood; cinematic grade includes it too).
- **Light Flash** — white `drawbox` flash on the cut (or at the start if there is no cut).
- **Shake** — micro-rotate jitter burst on the cut (subtle continuous shake if there is no cut).
- **Motion** — Move Forward (zoom in), Move Back (zoom out), **Spread Out** (zoom-out reveal: starts at 1.6x close, eases to full frame), Pan Left / Pan Right (zoomed pan) — all shaped by the selected auto curve.
- **Auto Curves** — easing curves on zoom/pan/scale/rotate: `Smooth` (sine ease-in-out), `Snappy` (exponential ease-out), `Cinematic Slow` (gentle sine).
- **3D Cuts** — video split at the cut point, rejoined with `xfade` (`zoomin`, or `radial` / `squeezev` via prompt).
- **Sound Effects** — per-effect toggles: **whoosh** (filtered noise sweep), **bass hit** (55 Hz decaying sine), **riser** (rising tone before the cut) — all synthesized with FFmpeg, mixed in at the cut; works even if the source video is silent (output gets an SFX audio track).
- **Speed** — Normal / Slow Motion (0.75x) / Fast (1.25x) / **Velocity Ramp** (segmented: 0–40% normal, 40–70% at 2x via `setpts`/`atempo`, 70–100% normal; video + audio).

## Presets (V1, still working)
| Preset | What it does |
|---|---|
| ⭐ Advanced Pro | Everything on: cinematic grade, 3D zoom, auto curves, 3D cut at 3s, whoosh+riser+bass-hit SFX, flash+shake, sharpen, title hook |
| 📱 Phone 3D Showcase | Slow 3D-feel rotate + perspective zoom, clean grade, animated product title, whoosh + hit SFX |
| 🎬 Cinematic | Film grade, vignette, smooth-curve zoom, fades |
| 🔍 3D Zoom | Snappy-curve 3D zoom punch-in, sharpen, whoosh |
| 🤡 Clown / Horror Hook | Dark grade, hook title, 3D cut + bass hit + flash/shake at 3s |
| 🎮 Gaming Montage | Fast pace, sharpen, 3D cut, whoosh+hit |
| ✨ Clean Minimal | Clean grade, title, smooth curves, fades |

## Prompt keywords
`ultra, horror, cinematic, glitch, rgb, grain, vignette, spread out, move forward, move back, pan left, pan right, shake, flash, 3d zoom, 3d cut, hard cut at 3 seconds, slow motion, fast, velocity / speed ramp, rotate, perspective, sharpen, sound effects, whoosh, riser, bass hit, auto curves (smooth/snappy/cinematic), captions, template <name>`, and a title in quotes: `big title "My Title"`. When several motions are requested, the earliest one in the prompt is the main motion and the rest are noted in the plan.

## API
- `GET /api/health` → `{ ok, app, version: "3.0", ffmpeg, ytdlp, whisper, font, fonts: [...], sources: ["upload","youtube","drive","direct"], presets, templates: 8, effects: [...] }`
- `GET /api/templates` → `{ templates: [{ id, name, icon, description, preset, settings }] }`
- `GET /api/source-info?url=<link>` → `{ type: youtube|drive|direct|invalid, driveId, isFolder, ytdlp }` (no download — handy for checking a link)
- `POST /api/fetch` (JSON: `{ url }`) → downloads the link and returns `{ sourceId, filename, originalName, type, size, meta }`
- `POST /api/plan` (JSON: `prompt`, `preset`, `template`, effect fields, caption fields) → parsed edit plan
- `POST /api/edit` — multipart (`video` file **or** `sourceId` **or** `sourceUrl` field, plus `prompt`, `preset`, `template`, `duration`, `format`, effect booleans, caption fields) **or** JSON (`{ sourceId | sourceUrl, prompt, ... }`) → `{ jobId, plan }`
  - Caption fields: `captionMode` (off|title|custom|whisper), `captionText`, `captionFont` (auto|dejavu-sans|liberation-sans|dejavu-serif|liberation-serif|dejavu-mono), `captionColor` (white|yellow|cyan|green|red|pink|orange), `captionStyle` (outline|glow|box|horror), `captionSize` (medium|large|xlarge), `captionPos` (bottom|center)
- `GET /api/jobs/:id` → job status / output (includes `captionChunks`, `captionNote` when captions were used)
- `GET /outputs/<file>` → download the edited mp4

## Run locally
```bash
npm start          # no dependencies to install — Node built-ins only
# open http://localhost:3000
```
Requires Node ≥ 18, **FFmpeg + ffprobe on PATH**, and **yt-dlp** for YouTube/page links (`pip install yt-dlp`, your distro package, or the standalone binary as `tools/yt-dlp` — `tools/` is git-ignored). Optional: `OPENAI_API_KEY` env enables Whisper speech-to-text captions.

## Deploy on Railway (important: FFmpeg + yt-dlp)
The app needs FFmpeg (rendering) and yt-dlp (link sources) in the cloud image. The included `nixpacks.toml` installs both:
```toml
[phases.setup]
nixPkgs = ["nodejs_20"]
aptPkgs = ["ffmpeg", "yt-dlp"]
```
The builder must be **Nixpacks** (Railpack Default ignores this file). Check `GET /api/health` after deploy — `ffmpeg` and `ytdlp` must be `true` and `version` should be `"3.0"`. To enable Whisper captions, add the `OPENAI_API_KEY` variable in Railway (never commit it).
Uploads/outputs are stored on local disk (`uploads/`, `outputs/`) and are **ephemeral** on most cloud hosts — download your edited video promptly; add a volume/object storage for permanence.

## Limitations (honest)
- This is **not** Adobe After Effects/Premiere and does not use their templates or true 3D models — "3D" effects are 2.5D (eased zoom/pan/rotate + xfade zoom transitions) rendered by FFmpeg, which is how the free GitHub editors work too.
- **YouTube may refuse downloads from cloud/datacenter IPs** (“Sign in to confirm you're not a bot”) — that is YouTube's bot check, not an app bug; it works from IPs YouTube trusts, or with a cookies-enabled yt-dlp setup (not included). Drive files must be shared publicly; very large Drive files may show a confirm page the app follows once.
- Whisper captions need a paid OpenAI API key on the server; without it the app uses title/custom captions instead (noted in the plan). Whisper chunk timing follows the transcript segments scaled to the edit's speed.
- One cut point (the main cut, default 3s) gets the 3D-cut/SFX/flash treatment per render. The velocity ramp is a 3-segment ramp (not per-frame continuous), and it is skipped when a 3D cut is also used.
- Glitch is applied as timed pulses, not a constant shift (a constant RGB shift looks like a broken file, not an edit).
- Rendering is CPU-based; long/large videos are slower on small cloud plans. Film grain increases output file size.

## V4 — Campaign Mode (Brief + Drive → Ready-to-Post Pack)

New top section in the app, modelled on the WhatsApp brief workflow:

1. Paste a **brief link** (Artist Influence / ClipCash briefs are read through the site's own public brief data — exact artist, song, hashtags, tags, caption, official TikTok + Instagram audio links with start times, edit types, deadline, payout and the Drive folder's video list) — or paste the brief text if a link fails.
2. Paste the **Google Drive folder link** (auto-filled from the brief; generic public folders are listed directly, sub-folders included) — or give one video link / upload one video.
3. Set **how many videos** you want and press start. Each video is edited to the brief: hook in the first 2 seconds, hard 3D cut at the brief's cut point, on-screen song title, word-by-word captions, generated SFX, template effects (auto-rotated per video), 9:16, capped at 8 Mbps so downloads stay phone-friendly.
4. Per video you get the full posting pack: the **video** (player + download), a separate **Title** with a Copy button, the **Music** line (official audio name, platform, Start–End timing, and buttons that open the Instagram / TikTok audio page), and **one copy-paste Caption block** (caption + hashtags + tags together) with a Copy button.

New API: `POST /api/brief` (read + parse a brief), `POST /api/campaign` (start a campaign job), `GET /api/campaigns/:id` (progress + posting packs). Single-source campaigns create variants (different start offset + template per video).

## V5 — Two Sections + A-to-Z Campaign Editing

- **Two separate sections, one tap to switch:** "🎯 CAMPAIGN MODE — Brief Link + Drive Link = Videos Ready" and "✂️ DUSRA EDITOR — Single Video Edit". Only the tapped section opens; nothing is mixed.
- **Front:** hacker × horror look (terminal-green scanlines, monospace hacker headers, red danger glow).
- **Brief read now shows ALL rules:** campaign name, artist, deadline, payout, hashtags, tags, themes, every edit type with its how-to-make steps, DO list, DON'T list, caption starters, creative direction, and clickable official audio links.
- **Length control:** Video Start second + **Minimum** and **Maximum** length. Output always lands inside min–max, never below the minimum: if a source clip is shorter than the minimum, the app **mixes 2–3 clips into one video** first, then edits it.
- **Official audio is APPLIED to the video:** the brief's matched song (playable preview file) is laid over the edit from its exact start time, replacing the source audio; SFX stay on top. If no playable audio exists in the brief, the item says so and the posting pack still carries the official audio link + timing.
- **Animated multi-color text:** the hook title is a transparent multi-color card (every word a different color) that slides/fades in; captions animate in per chunk (slide-up + fade) and cycle colors chunk by chunk.
- **Proper edits per brief:** hook in first 2s, hard 3D cut at the brief's cut point, sharpen/HD grade, filters, glitch/RGB pulses, grain, SFX — via the rotating template styles.
- **Brief-only campaigns (no Drive link):** choose the content type (Music Video / Movie Edits / TV Edits / Meme / Reaction) or a search query — the app searches YouTube, downloads matching videos itself, applies the official audio and edits them. Dropbox file/folder links are also accepted as the source.
