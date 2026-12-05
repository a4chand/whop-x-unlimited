// A4 Auto Editor V4 (V4 adds CAMPAIGN MODE: brief link + Drive folder -> N edited videos + ready-to-post pack)
// A4 Auto Editor V3 — zero-dependency Node server (built-in modules only)
// Upload video + ONE text prompt -> advanced automatic edit rendered with FFmpeg.
// V2 adds: TEMPLATES system (one-tap full edits), visible EFFECT toggles that
// really change the render (3D effects, glitch/RGB split pulses, film grain,
// vignette, light flash, shake, spread-out reveal, move forward/back, pan,
// velocity speed-ramp), per-SFX toggles, and an extended prompt parser.
// V3 adds: VIDEO SOURCES (upload / YouTube via yt-dlp / public Google Drive
// file / any direct video link, POST /api/fetch + sourceId/sourceUrl on
// /api/edit, SSRF-guarded) and AUTO CAPTIONS (word-by-word burned-in captions
// from title or custom text, or Whisper speech-to-text when OPENAI_API_KEY is
// set) with font / color / style / size / position selection.
// Pipeline: OpenMontage-style prompt->plan, HyperFrames/Remotion-style motion
// graphics (animated title, eased zoom/pan/scale "auto curves"), 3D cuts
// (segment + xfade zoom/radial/squeeze), generated sound effects (whoosh /
// bass hit / riser, synthesized with FFmpeg — no external files, no paid APIs).
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const dns = require('dns');
const net = require('net');
const { spawn, execFile } = require('child_process');
const crypto = require('crypto');

const ROOT = __dirname;
const UPLOADS = path.join(ROOT, 'uploads');
const OUTPUTS = path.join(ROOT, 'outputs');
const TMP = path.join(ROOT, 'data', 'tmp');
for (const d of [UPLOADS, OUTPUTS, TMP]) fs.mkdirSync(d, { recursive: true });
const PORT = process.env.PORT || 3000;
const MAX_UPLOAD = 2 * 1024 * 1024 * 1024; // 2GB — user ki taraf se koi size cap nahi (Drive par jitna marzi); container disk hi asal ceiling hai
const VERSION = '5.0.3-drive'; // bump on every editor change — /api/health se pata chalta hai kaunsi deploy live hai
// V3 fetch limits
const MAX_FETCH = 2 * 1024 * 1024 * 1024;          // 2GB cap for downloaded sources — 200MB wala cap hata diya (user: jitna marzi)
const FETCH_TIMEOUT = 120 * 1000;             // 120s per download / yt-dlp run
const ALLOW_LOCAL_SOURCE = process.env.ALLOW_LOCAL_SOURCE === '1'; // TEST-ONLY SSRF override

const FONT_CANDIDATES = [
  '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',
  '/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf',
  '/System/Library/Fonts/Supplemental/Arial Bold.ttf',
  'C:/Windows/Fonts/arialbd.ttf',
];
const FONT = FONT_CANDIDATES.find(f => { try { return fs.existsSync(f); } catch { return false; } }) || null;
let FFMPEG_OK = false;
execFile('ffmpeg', ['-version'], e => { FFMPEG_OK = !e; });

// Aakhri hifazat (Railway resilience): kisi async rasta mein pakdi na jaane
// wali ghalti poora editor process na maar de — warna beech wali saari
// campaigns khatam aur /auto-editor-app/* 502 ho jata hai jab tak panel
// dobara start na ho. Error log karo, process ko zinda rakho; jis
// campaign/job mein ghalti aayi wo apni try/catch se fail hogi. (Agar error
// waqai fatal ho — jese memory khatam — to process phir bhi mar sakta hai;
// us ke liye server.mjs mein auto-respawn hai.)
process.on('uncaughtException', (e) => { console.error('Auto Editor uncaughtException:', (e && e.stack) || e); });
process.on('unhandledRejection', (e) => { console.error('Auto Editor unhandledRejection:', (e && e.stack) || e); });

// ---------------- V3: caption fonts (name -> file, resolved on this machine) ----------------
const FONT_FILES = {
  'dejavu-sans': ['/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf', '/System/Library/Fonts/Supplemental/Arial Bold.ttf', 'C:/Windows/Fonts/arialbd.ttf'],
  'liberation-sans': ['/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf', '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf'],
  'dejavu-serif': ['/usr/share/fonts/truetype/dejavu/DejaVuSerif-Bold.ttf', '/usr/share/fonts/truetype/liberation/LiberationSerif-Bold.ttf'],
  'liberation-serif': ['/usr/share/fonts/truetype/liberation/LiberationSerif-Bold.ttf', '/usr/share/fonts/truetype/dejavu/DejaVuSerif-Bold.ttf'],
  'dejavu-mono': ['/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf', '/usr/share/fonts/truetype/liberation/LiberationMono-Bold.ttf'],
};
const FONT_LABELS = { 'dejavu-sans': 'DejaVu Sans Bold', 'liberation-sans': 'Liberation Sans Bold', 'dejavu-serif': 'DejaVu Serif Bold', 'liberation-serif': 'Liberation Serif Bold', 'dejavu-mono': 'DejaVu Mono Bold' };
function resolveFontFile(name) {
  const list = FONT_FILES[name] || FONT_FILES['dejavu-sans'];
  return list.find(f => { try { return fs.existsSync(f); } catch { return false; } }) || FONT;
}
// "Auto Font": the template/preset picks — horror -> Serif Bold, gaming -> Mono Bold, else Sans Bold.
function autoFontFor(plan) {
  if (plan && plan.horror) return 'dejavu-serif';
  if (plan && (plan.template === 'gaming-rage' || plan.template === 'velocity-ramp' || plan.preset === 'gaming')) return 'dejavu-mono';
  return 'dejavu-sans';
}
const CAPTION_COLORS = { white: 'white', yellow: 'yellow', cyan: 'cyan', green: '0x39FF14', red: '0xFF2222', pink: '0xFF6EC7', orange: 'orange', multi: 'yellow' };
const CAPTION_PALETTE = ['yellow', 'cyan', '0xFF6EC7', 'white', '0x39FF14', 'orange'];
const CAPTION_COLOR_LABELS = { white: 'White', yellow: 'Yellow', cyan: 'Cyan', green: 'Neon Green', red: 'Horror Red', pink: 'Pink', orange: 'Orange' };
const CAPTION_STYLES = ['outline', 'glow', 'box', 'horror'];
const CAPTION_SIZES = { medium: 0.045, large: 0.06, xlarge: 0.075 };
const CAPTION_MODES = ['off', 'title', 'custom', 'whisper'];

// ---------------- V3: yt-dlp detection (system PATH first, then tools/) ----------------
let YTDLP_BIN = null, YTDLP_OK = false;
function detectYtdlpOnce() {
  if (YTDLP_BIN) return Promise.resolve(true);
  const candidates = ['yt-dlp',
    path.join(process.env.HOME || '', '.local', 'bin', 'yt-dlp'),
    '/usr/local/bin/yt-dlp', '/usr/bin/yt-dlp',
    path.join(ROOT, 'tools', 'yt-dlp')];
  return new Promise(resolve => {
    let i = 0;
    const next = () => {
      if (i >= candidates.length) return resolve(false);
      const bin = candidates[i++];
      execFile(bin, ['--version'], e => { if (!e) { YTDLP_BIN = bin; YTDLP_OK = true; resolve(true); } else next(); });
    };
    next();
  });
}
detectYtdlpOnce();

// ---------------- Presets (V1, kept working) ----------------
const PRESETS = {
  cinematic:      { label: 'Cinematic',        text: 'cinematic color grade, fade in out, zoom, auto curves smooth, big title' },
  '3d-zoom':      { label: '3D Zoom',          text: '3d zoom punch in, zoom on face, auto curves snappy, sharpen, sound effects whoosh' },
  'clown-horror': { label: 'Clown/Horror Hook',text: 'horror hook in first 2 seconds, hard cut at 3 seconds, 3d cut, zoom on face, dark cinematic, big title, sound effects bass hit, flash shake' },
  gaming:         { label: 'Gaming Montage',   text: 'gaming montage, fast, sharpen, hard cut at 3 seconds, 3d cut, sharpen, big title, zoom, auto curves snappy, sound effects whoosh hit' },
  minimal:        { label: 'Clean Minimal',    text: 'clean minimal, fade in out, big title, auto curves smooth' },
  'phone-3d':     { label: 'Phone 3D Showcase',text: 'phone product showcase, slow 3d rotate perspective zoom, auto curves cinematic slow, clean grade, animated product title, sound effects whoosh hit, fade in out' },
  'advanced-pro': { label: 'Advanced Pro',     text: 'advanced pro, cinematic, 3d zoom, auto curves smooth, 3d cut hard cut at 3 seconds, sound effects whoosh riser bass hit, flash shake, sharpen, big title, hook in first 2 seconds, fade in out, speed ramp' },
};

// ---------------- Templates (V2) ----------------
// One-tap ready edits: a template applies its full settings (preset + effects
// + toggles + curve + sfx) at once. `prompt` feeds extra keywords to the
// parser; `settings` are explicit overrides applied after keyword parsing.
const TEMPLATES = [
  { id: 'ultra-3d-horror', name: 'Ultra 3D Horror', icon: '👹',
    description: 'Maximum horror: 3D zoom, RGB glitch pulses, film grain, dark vignette, flash + shake, 3D cut, bass hit & riser.',
    preset: 'clown-horror',
    prompt: 'ultra horror, 3d zoom, glitch rgb, grain, vignette, flash, shake, hard cut at 3 seconds, 3d cut, sound effects whoosh riser bass hit, big title',
    settings: { curve: 'snappy', autoCurves: true, motion: 'forward', fx3d: true, glitch: true, grain: true, vignette: true, flash: true, shake: true, threeDCut: true, sfx: true, sfxWhoosh: true, sfxHit: true, sfxRiser: true } },
  { id: 'clown-horror', name: 'Clown Horror Hook', icon: '🤡',
    description: 'Scary clown hook in the first 2 seconds, hard 3D cut at 3s, bass hit, flash + shake.',
    preset: 'clown-horror',
    prompt: 'horror hook in first 2 seconds, hard cut at 3 seconds, 3d cut, zoom on face, big title, sound effects whoosh bass hit, flash shake',
    settings: { curve: 'snappy', autoCurves: true, motion: 'forward', fx3d: true, glitch: false, grain: false, vignette: true, flash: true, shake: true, threeDCut: true, sfx: true, sfxWhoosh: true, sfxHit: true, sfxRiser: false } },
  { id: 'phone-3d', name: 'Phone 3D Showcase', icon: '📱',
    description: 'Phone/product 3D showcase: slow rotate + perspective zoom, clean grade, whoosh + hit SFX.',
    preset: 'phone-3d',
    prompt: 'phone product showcase, slow 3d rotate perspective zoom, clean grade, animated product title, sound effects whoosh hit, fade in out',
    settings: { curve: 'cinematic', autoCurves: true, fx3d: true, glitch: false, grain: false, vignette: false, flash: false, shake: false, threeDCut: false, sfx: true, sfxWhoosh: true, sfxHit: true, sfxRiser: false } },
  { id: 'spread-out-reveal', name: 'Spread Out Reveal', icon: '🌌',
    description: 'Starts tight and close, then spreads out to the full wide frame on a smooth auto curve. Cinematic + whoosh.',
    preset: 'cinematic',
    prompt: 'spread out reveal, cinematic, auto curves smooth, big title, sound effects whoosh, fade in out',
    settings: { curve: 'smooth', autoCurves: true, motion: 'spread', fx3d: true, glitch: false, grain: false, vignette: true, flash: false, shake: false, threeDCut: false, sfx: true, sfxWhoosh: true, sfxHit: false, sfxRiser: false } },
  { id: 'glitch-rgb', name: 'Glitch RGB', icon: '📺',
    description: 'RGB-split glitch pulses, film grain and a snappy zoom — broken-signal energy.',
    preset: 'gaming',
    prompt: 'glitch rgb split, grain, 3d zoom, shake, sound effects whoosh bass hit, auto curves snappy, big title',
    settings: { curve: 'snappy', autoCurves: true, motion: 'forward', fx3d: true, glitch: true, grain: true, vignette: false, flash: false, shake: true, threeDCut: false, sfx: true, sfxWhoosh: true, sfxHit: true, sfxRiser: false } },
  { id: 'cinematic-ultra', name: 'Cinematic Ultra', icon: '🎬',
    description: 'Film look pushed further: cinematic grade, grain, vignette and a slow cinematic-curve zoom.',
    preset: 'cinematic',
    prompt: 'cinematic, grain, vignette, 3d zoom, auto curves cinematic, big title, fade in out, sound effects whoosh',
    settings: { curve: 'cinematic', autoCurves: true, motion: 'forward', fx3d: true, glitch: false, grain: true, vignette: true, flash: false, shake: false, threeDCut: false, sfx: true, sfxWhoosh: true, sfxHit: false, sfxRiser: false } },
  { id: 'gaming-rage', name: 'Gaming Rage', icon: '🎮',
    description: 'Fast pace, glitch hits, shake, flash, 3D cut and full SFX — montage rage energy.',
    preset: 'gaming',
    prompt: 'gaming montage, fast, glitch, shake, flash, hard cut at 3 seconds, 3d cut, big title, sound effects whoosh riser bass hit',
    settings: { curve: 'snappy', autoCurves: true, motion: 'forward', fx3d: true, glitch: true, grain: false, vignette: false, flash: true, shake: true, threeDCut: true, speed: 'fast', sfx: true, sfxWhoosh: true, sfxHit: true, sfxRiser: true } },
  { id: 'velocity-ramp', name: 'Velocity / Speed Ramp', icon: '⚡',
    description: 'Velocity edit: normal speed → fast punch → normal, with snappy-curve zoom and whoosh + hit.',
    preset: 'gaming',
    prompt: 'velocity speed ramp, 3d zoom, auto curves snappy, sharpen, sound effects whoosh bass hit, big title',
    settings: { curve: 'snappy', autoCurves: true, motion: 'forward', fx3d: true, glitch: false, grain: false, vignette: false, flash: false, shake: false, threeDCut: false, speed: 'ramp', sfx: true, sfxWhoosh: true, sfxHit: true, sfxRiser: false } },
];
const EFFECTS = ['3d-effects', 'glitch-rgb', 'film-grain', 'vignette', 'light-flash', 'shake',
  'spread-out', 'move-forward', 'move-back', 'pan-left', 'pan-right', 'auto-curves', '3d-cut',
  'sfx-whoosh', 'sfx-bass-hit', 'sfx-riser', 'speed-ramp', 'animated-title'];
const MOTIONS = ['none', 'forward', 'back', 'spread', 'pan-left', 'pan-right'];
const MOTION_STEPS = {
  forward: 'Move Forward: 3D zoom push-in',
  back: 'Move Back: zoom-out reveal (ends wide)',
  spread: 'Spread Out: starts tight/close, spreads out to the full frame with an auto curve',
  'pan-left': 'Pan Left across the frame (zoomed pan)',
  'pan-right': 'Pan Right across the frame (zoomed pan)',
};

function setSpeed(plan, s) {
  plan.slowMo = s === 'slow'; plan.fast = s === 'fast'; plan.speedRamp = s === 'ramp';
}
function applySettings(plan, s) {
  if (!s) return;
  if (s.curve) plan.curve = s.curve;
  if (s.autoCurves !== undefined) plan.autoCurves = !!s.autoCurves;
  if (s.motion && MOTIONS.includes(s.motion)) { plan.motion = s.motion; if (s.motion !== 'none') plan.zoom = true; }
  if (s.fx3d === false) { plan.zoom = false; plan.zoom3d = false; plan.rotate3d = false; plan.motion = 'none'; }
  if (s.glitch !== undefined) plan.glitch = !!s.glitch;
  if (s.grain !== undefined) plan.grain = !!s.grain;
  if (s.vignette !== undefined) plan.vignette = !!s.vignette;
  if (s.flash !== undefined) plan.flash = !!s.flash;
  if (s.shake !== undefined) plan.shake = !!s.shake;
  if (s.threeDCut !== undefined) { plan.threeDCut = !!s.threeDCut; if (plan.threeDCut && plan.hardCutAt === null) plan.hardCutAt = 3; }
  if (s.speed && ['normal', 'slow', 'fast', 'ramp'].includes(s.speed)) setSpeed(plan, s.speed);
  if (s.sfx !== undefined) plan.sfx = !!s.sfx;
  if (s.sfxWhoosh !== undefined) plan.sfxWhoosh = !!s.sfxWhoosh;
  if (s.sfxHit !== undefined) plan.sfxHit = !!s.sfxHit;
  if (s.sfxRiser !== undefined) plan.sfxRiser = !!s.sfxRiser;
  if (plan.sfxWhoosh || plan.sfxHit || plan.sfxRiser) plan.sfx = true;
}
function findTemplate(id) { return TEMPLATES.find(t => t.id === id) || null; }
function findTemplateInText(p) {
  return TEMPLATES.find(t => p.includes(t.id) || p.includes(t.name.toLowerCase())) || null;
}

// ---------------- Prompt -> Edit Plan ----------------
function parsePrompt(rawPrompt, preset, opts = {}) {
  const raw = (rawPrompt || '').trim();
  const pRaw = raw.toLowerCase();
  // Template: explicit (opts/UI) wins, else detect "template <name>" / name in prompt
  let template = (opts.template && findTemplate(opts.template)) || null;
  if (!template) { const tm = pRaw.match(/template[:\s]+([a-z0-9\- ]{3,40})/); if (tm) template = TEMPLATES.find(t => tm[1].includes(t.id) || t.name.toLowerCase().split(' ').some(w => w.length > 3 && tm[1].includes(w))) || null; }
  if (!template) template = findTemplateInText(pRaw);
  const effPreset = preset || (template && template.preset) || null;
  const presetDef = effPreset && PRESETS[effPreset];
  let text = raw;
  if (presetDef) text = (text + ' ' + presetDef.text).trim();
  if (template) text = (text + ' ' + template.prompt).trim();
  const p = text.toLowerCase();

  const plan = {
    rawPrompt: rawPrompt || '', preset: effPreset || null, presetLabel: presetDef ? presetDef.label : null,
    template: template ? template.id : null, templateName: template ? template.name : null,
    steps: [], title: null, titleSeconds: 2,
    zoom: false, zoom3d: false, cinematic: false, horror: false, sharpen: false,
    slowMo: false, fast: false, speedRamp: false, speed: 'normal', hardCutAt: null, hookFirst2s: false,
    captions: false, fades: true, loudnorm: true,
    // V3 captions: mode off|title|custom|whisper + styling
    caption: { mode: 'off', text: '', font: 'auto', fontFile: null, fontLabel: null, color: 'yellow', style: 'outline', size: 'large', pos: 'bottom' },
    autoCurves: false, curve: 'smooth',           // smooth | snappy | cinematic
    sfx: false, sfxWhoosh: false, sfxHit: false, sfxRiser: false,
    threeDCut: false, xfade: 'zoomin', flashShake: false,
    rotate3d: false, phoneShowcase: false, advancedPro: false,
    // V2 effects
    fx3d: false, glitch: false, grain: false, vignette: false, flash: false, shake: false,
    motion: 'none', motionAlso: [], ultra: false,
  };
  let m = text.match(/title\s*[:\-]?\s*["'“]([^"'”]+)["'”]/i) || text.match(/["'“]([^"'”]{2,60})["'”]/);
  if (m) plan.title = m[1].trim();
  if (/advanced pro/.test(p)) plan.advancedPro = true;
  if (/phone|product showcase|showcase/.test(p)) { plan.phoneShowcase = true; plan.rotate3d = true; }
  if (/rotate|perspective/.test(p)) plan.rotate3d = true;
  if (/3d|zoom|punch/.test(p)) { plan.zoom = true; plan.zoom3d = /3d/.test(p); }
  if (/cinematic|film|movie|clean grade/.test(p)) plan.cinematic = true;
  if (/horror|clown|scary|dark/.test(p)) { plan.horror = true; plan.cinematic = true; }
  if (/hook|first 2/.test(p)) plan.hookFirst2s = true;
  if (/slow motion|slow-mo/.test(p)) plan.slowMo = true;
  if (/fast|speed up/.test(p) && !plan.slowMo) plan.fast = true;
  if (/speed ramp|ramp|velocity/.test(p)) plan.speedRamp = true;
  const cut = p.match(/(?:hard )?cut at\s*(\d+(?:\.\d+)?)/);
  if (cut) plan.hardCutAt = parseFloat(cut[1]);
  if (/3d cut|transition/.test(p)) plan.threeDCut = true;
  if (plan.threeDCut && plan.hardCutAt === null) plan.hardCutAt = 3;
  if (/sharpen|crisp|hd/.test(p)) plan.sharpen = true;
  if (/caption|subtitle/.test(p)) plan.captions = true;
  // Auto curves
  if (/auto curves|curves|easing/.test(p) || plan.advancedPro || plan.phoneShowcase) {
    plan.autoCurves = true;
    if (/snappy/.test(p)) plan.curve = 'snappy';
    else if (/cinematic/.test(p)) plan.curve = 'cinematic';
    else plan.curve = 'smooth';
  }
  if (opts.curve && ['smooth', 'snappy', 'cinematic'].includes(opts.curve)) { plan.autoCurves = true; plan.curve = opts.curve; }
  if (opts.autoCurves === false) plan.autoCurves = false;
  // Sound effects (V1 behaviour)
  if (/sound effect|sfx|whoosh|bass hit|riser/.test(p) || plan.advancedPro) {
    plan.sfx = true;
    plan.sfxWhoosh = /whoosh/.test(p) || plan.advancedPro;
    plan.sfxHit = /hit|bass|drop|impact/.test(p) || plan.advancedPro || plan.phoneShowcase;
    plan.sfxRiser = /riser/.test(p) || plan.advancedPro;
  }
  if (opts.sfx === true) { plan.sfx = true; plan.sfxWhoosh = true; plan.sfxHit = true; }
  if (opts.sfx === false) plan.sfx = false;
  if (opts.threeDCut === true) { plan.threeDCut = true; if (plan.hardCutAt === null) plan.hardCutAt = 3; }
  if (opts.threeDCut === false) plan.threeDCut = false;
  if (/radial/.test(p)) plan.xfade = 'radial';
  if (/squeeze/.test(p)) plan.xfade = 'squeezev';
  if (/flash/.test(p) || plan.advancedPro) plan.flash = true;
  if (/shake/.test(p) || plan.advancedPro) plan.shake = true;

  // ---- V2 keywords ----
  if (/glitch|rgb/.test(p)) plan.glitch = true;
  if (/grain|film grain|noise/.test(p)) plan.grain = true;
  if (/vignette/.test(p)) plan.vignette = true;
  if (/ultra/.test(p)) { plan.ultra = true; plan.glitch = true; plan.grain = true; plan.vignette = true; }
  // Motion: earliest keyword in the text wins (user's own words come first)
  const motionCands = [];
  const addCand = (re, mo) => { const mm = p.match(re); if (mm) motionCands.push({ i: mm.index, mo }); };
  addCand(/spread out|spread|reveal/, 'spread');
  addCand(/move forward|push in|move in/, 'forward');
  addCand(/move back|pull back|zoom out/, 'back');
  addCand(/pan left/, 'pan-left');
  addCand(/pan right/, 'pan-right');
  if (motionCands.length) {
    motionCands.sort((a, b) => a.i - b.i);
    plan.motion = motionCands[0].mo; plan.zoom = true;
    plan.motionAlso = [...new Set(motionCands.map(c => c.mo))].filter(x => x !== plan.motion);
  }

  // Template settings override keywords, explicit UI/API opts override template
  if (template) applySettings(plan, template.settings);
  applySettings(plan, {
    curve: undefined, autoCurves: opts.autoCurves, motion: opts.motion, fx3d: opts.fx3d,
    glitch: opts.glitch, grain: opts.grain, vignette: opts.vignette, flash: opts.flash, shake: opts.shake,
    threeDCut: opts.threeDCut, speed: opts.speed,
    sfxWhoosh: opts.sfxWhoosh, sfxHit: opts.sfxHit, sfxRiser: opts.sfxRiser,
  });
  if (opts.autoCurves !== undefined) plan.autoCurves = !!opts.autoCurves;
  if (opts.curve && ['smooth', 'snappy', 'cinematic'].includes(opts.curve)) plan.curve = opts.curve;

  // ---- V3 captions: resolve mode + styling (explicit opts win; the V1/V2
  // "captions" prompt keyword means Auto-from-Title) ----
  {
    const cap = plan.caption;
    let mode = (opts.captionMode && CAPTION_MODES.includes(opts.captionMode)) ? opts.captionMode : null;
    if (!mode && plan.captions) mode = 'title';
    if (mode) cap.mode = mode;
    if (opts.captionText) cap.text = String(opts.captionText).slice(0, 500);
    if (opts.captionFont && (opts.captionFont === 'auto' || FONT_FILES[opts.captionFont])) cap.font = opts.captionFont;
    if (opts.captionColor && CAPTION_COLORS[opts.captionColor]) cap.color = opts.captionColor;
    if (opts.captionStyle && CAPTION_STYLES.includes(opts.captionStyle)) cap.style = opts.captionStyle;
    if (opts.captionSize && CAPTION_SIZES[opts.captionSize]) cap.size = opts.captionSize;
    if (opts.captionPos && ['bottom', 'center'].includes(opts.captionPos)) cap.pos = opts.captionPos;
    if (cap.mode === 'custom' && !cap.text && plan.title) cap.text = plan.title;
    if (cap.mode === 'title' && !cap.text) cap.text = plan.title || '';
    const fontName = cap.font === 'auto' ? autoFontFor(plan) : cap.font;
    cap.fontFile = resolveFontFile(fontName);
    cap.fontLabel = (cap.font === 'auto' ? 'Auto → ' : '') + (FONT_LABELS[fontName] || fontName);
    plan.captions = cap.mode !== 'off';
  }

  // Finalize derived fields (an explicit motion:"none" from UI/API is respected)
  if (opts.motion === 'none') plan.motion = 'none';
  else if (plan.motion === 'none' && plan.zoom) plan.motion = 'forward';
  plan.fx3d = !!(plan.zoom || plan.rotate3d || plan.motion !== 'none');
  plan.flashShake = !!(plan.flash && plan.shake);
  plan.speed = plan.slowMo ? 'slow' : plan.fast ? 'fast' : plan.speedRamp ? 'ramp' : 'normal';

  // Human-readable steps (shown to the user)
  if (plan.template) plan.steps.push(`Template applied: "${plan.templateName}" — one-tap full settings (preset + effects + curve + SFX)`);
  if (plan.title) plan.steps.push(`Animated title "${plan.title}" — entrance in first ${plan.titleSeconds}s (big, bold, boxed)`);
  if (plan.hookFirst2s) plan.steps.push('Hook in first 2 seconds (title + zoom start immediately)');
  if (plan.motion !== 'none') plan.steps.push(MOTION_STEPS[plan.motion] + (plan.zoom3d ? ' (3D-feel zoompan)' : ' (zoompan)'));
  else if (plan.zoom) plan.steps.push('Smooth zoom-in (zoompan)');
  if (plan.motionAlso && plan.motionAlso.length) plan.steps.push(`Also requested: ${plan.motionAlso.join(', ')} (main motion "${plan.motion}" applied)`);
  if (plan.autoCurves) plan.steps.push(`Auto Curves: "${plan.curve}" easing applied to zoom / pan / scale / rotate`);
  if (plan.rotate3d) plan.steps.push('3D-feel rotate + perspective zoom (slow showcase turn)');
  if (plan.threeDCut) plan.steps.push(`3D Cut at ${plan.hardCutAt}s: segment split + xfade "${plan.xfade}" transition (0.5s)`);
  else if (plan.hardCutAt !== null) plan.steps.push(`Hard cut point at ${plan.hardCutAt}s (flash/shake marker)`);
  if (plan.flash) plan.steps.push('Light flash on the cut');
  if (plan.shake) plan.steps.push('Shake impact (micro-rotate jitter on the cut)');
  if (plan.glitch) plan.steps.push('Glitch / RGB split pulses (rgbashift at the cut + every ~2.5s)');
  if (plan.grain) plan.steps.push('Film grain (animated temporal noise)');
  if (plan.speedRamp) plan.steps.push('Velocity speed ramp: normal → 2x fast punch (40–70%) → normal');
  if (plan.slowMo) plan.steps.push('Slow motion (0.75x)');
  if (plan.fast) plan.steps.push('Fast pace (1.25x)');
  if (plan.cinematic) plan.steps.push(plan.horror ? 'Dark horror cinematic grade + vignette' : 'Cinematic color grade + vignette');
  else if (plan.vignette) plan.steps.push('Vignette + dark edges');
  if (plan.phoneShowcase) plan.steps.push('Phone 3D Showcase: clean grade + product title + showcase motion');
  if (plan.sharpen) plan.steps.push('Sharpen / detail enhance');
  if (plan.captions) {
    const cap = plan.caption;
    const styleTxt = { outline: 'Bold Outline', glow: 'Neon Glow', box: 'Box Background', horror: 'Horror (red + big)' }[cap.style];
    const modeTxt = cap.mode === 'whisper' ? 'Speech-to-Text (Whisper API — title fallback if no API key)'
      : cap.mode === 'custom' ? `Custom text: "${(cap.text || '').slice(0, 60)}"`
      : `Auto from Title: "${(cap.text || plan.title || '').slice(0, 60)}"`;
    plan.steps.push(`Captions: ${modeTxt} — word-by-word animated, ${cap.fontLabel}, color ${CAPTION_COLOR_LABELS[cap.color]}, style ${styleTxt}, size ${cap.size}, position ${cap.pos}`);
  }
  if (plan.sfx) {
    const fx = [plan.sfxWhoosh && 'whoosh at cut', plan.sfxHit && 'bass hit / drop impact at cut', plan.sfxRiser && 'riser before cut'].filter(Boolean).join(', ');
    if (fx) plan.steps.push(`Generated Sound Effects (synthesized, no files needed): ${fx}`);
  }
  plan.steps.push('Fade in / fade out', 'Audio: loudnorm + SFX mix (SFX track created even if source is silent)', 'Scale/crop to chosen format');
  return plan;
}

function escapeDrawtext(s) {
  return s.replace(/\\/g, '\\\\').replace(/:/g, '\\:').replace(/'/g, "\\'").replace(/%/g, '\\%')
          .replace(/\[/g, '\\[').replace(/\]/g, '\\]').replace(/;/g, '\\;').replace(/,/g, '\\,');
}

// Easing progress expression for zoompan. on = frame number, T = total frames.
// Returns a 0..1 progress value shaped by the selected auto curve.
function progressExpr(curve, T, useCurves) {
  if (!useCurves) return `on/${T}`;
  if (curve === 'snappy') return `(1-exp(-4*on/${T}))`;        // exponential ease-out
  if (curve === 'cinematic') return `(0.5-0.5*cos(PI*on/${T}))`; // gentle sine ease-in-out
  return `(0.5-0.5*cos(PI*on/${T}))`;                            // smooth sine ease-in-out
}
// Builds the zoompan filter for the plan's motion:
//  forward = push-in, back = zoom-out reveal, spread = strong zoom-out
//  reveal (starts close, spreads to full frame), pan-left/right = zoomed pan.
function zoomFilter(plan, duration, W, H) {
  const T = Math.max(30, Math.round(duration * 30));
  const pr = progressExpr(plan.curve, T, plan.autoCurves);
  let z, x = `iw/2-(iw/zoom/2)`, y = `ih/2-(ih/zoom/2)`;
  if (plan.motion === 'back') z = `1.42-0.42*${pr}`;
  else if (plan.motion === 'spread') z = `1.6-0.6*${pr}`;
  else if (plan.motion === 'pan-left') { z = `1.3`; x = `(iw-iw/zoom)*(1-${pr})`; }
  else if (plan.motion === 'pan-right') { z = `1.3`; x = `(iw-iw/zoom)*${pr}`; }
  else z = `1+0.38*${pr}`; // forward
  return `zoompan=z='${z}':x='${x}':y='${y}':d=1:s=${W}x${H}:fps=30`;
}
// Glitch: RGB channel split (rgbashift) enabled in short pulses — at the cut
// point and every ~2.5s — so the picture "glitches" instead of shifting forever.
function glitchFilter(cutT) {
  let en = `lt(mod(t\\,2.5)\\,0.12)`;
  if (cutT !== null) en += `+between(t\\,${Math.max(0, cutT - 0.05).toFixed(2)}\\,${(cutT + 0.3).toFixed(2)})`;
  return `rgbashift=rh=14:gh=7:bh=-14:edge=smear:enable='${en}'`;
}

// ---------------- Multipart (built-in only) ----------------
function parseMultipart(req) {
  return new Promise((resolve, reject) => {
    const ct = req.headers['content-type'] || '';
    const bm = ct.match(/boundary=(?:"([^"]+)"|([^;]+))/);
    if (!bm) return reject(new Error('Not multipart'));
    const boundary = Buffer.from('--' + (bm[1] || bm[2]));
    const chunks = []; let size = 0;
    req.on('data', c => { size += c.length; if (size > MAX_UPLOAD) { reject(new Error('File bahut badi hai (2 GB se zyada) — itni badi file seedha upload nahi hoti; file ko Google Drive ya Dropbox par rakho aur uska link do, ya chhoti file upload karo')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => {
      try {
        const body = Buffer.concat(chunks); const fields = {}; let file = null;
        let idx = body.indexOf(boundary);
        while (idx !== -1) {
          let start = idx + boundary.length;
          if (body[start] === 13 && body[start + 1] === 10) start += 2;
          if (body[start] === 45 && body[start + 1] === 45) break;
          const headEnd = body.indexOf('\r\n\r\n', start); if (headEnd === -1) break;
          const head = body.slice(start, headEnd).toString('utf8');
          const next = body.indexOf(boundary, headEnd + 4); if (next === -1) break;
          let data = body.slice(headEnd + 4, next);
          if (data.length >= 2 && data[data.length - 2] === 13 && data[data.length - 1] === 10) data = data.slice(0, data.length - 2);
          const nameM = head.match(/name="([^"]+)"/); const fileM = head.match(/filename="([^"]*)"/);
          if (nameM && fileM && fileM[1]) file = { field: nameM[1], filename: fileM[1], data };
          else if (nameM) fields[nameM[1]] = data.toString('utf8');
          idx = next;
        }
        resolve({ fields, file });
      } catch (e) { reject(e); }
    });
    req.on('error', reject);
  });
}

function probe(file) {
  return new Promise(resolve => {
    execFile('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file], (e, out) => {
      if (e) return resolve({});
      try { const j = JSON.parse(out); const v = (j.streams || []).find(s => s.codec_type === 'video'); const a = (j.streams || []).find(s => s.codec_type === 'audio');
        resolve({ hasAudio: !!a, duration: parseFloat(j.format && j.format.duration) || 0, width: v && v.width, height: v && v.height }); }
      catch { resolve({}); }
    });
  });
}
function run(cmd, args) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args); let err = '';
    p.stderr.on('data', d => { err = (err + d.toString()).slice(-4000); });
    p.on('error', reject);
    p.on('close', code => code === 0 ? resolve() : reject(new Error(cmd + ' failed: ' + err.slice(-1200))));
  });
}

// ---------------- V3: Video sources (YouTube / Drive / direct link) ----------------
const sources = new Map(); // sourceId -> { id, path, filename, originalName, type, url }
const VIDEO_EXTS = ['.mp4', '.mov', '.mkv', '.webm'];

function isPrivateIp(ip) {
  if (!ip) return true;
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) || (a === 169 && b === 254) || a >= 224;
  }
  const low = ip.toLowerCase();
  return low === '::1' || low === '::' || low.startsWith('fc') || low.startsWith('fd') || low.startsWith('fe8') || low.startsWith('fe9') || low.startsWith('fea') || low.startsWith('feb');
}
async function assertPublicUrl(u) {
  if (!['http:', 'https:'].includes(u.protocol)) throw new Error('Only http/https links are allowed');
  if (ALLOW_LOCAL_SOURCE) return; // test-only override (env ALLOW_LOCAL_SOURCE=1)
  const host = u.hostname.toLowerCase();
  if (host === 'localhost' || host.endsWith('.local')) throw new Error('Local addresses are not allowed');
  if (net.isIP(host)) { if (isPrivateIp(host)) throw new Error('Private/local IP addresses are not allowed'); return; }
  const addrs = await dns.promises.lookup(host, { all: true }).catch(() => []);
  if (!addrs.length) throw new Error('Could not resolve host: ' + host);
  for (const a of addrs) if (isPrivateIp(a.address)) throw new Error('Link resolves to a private/local address — not allowed');
}
// Stream an http/https URL to a file, following redirects (each re-validated).
function downloadHttp(urlStr, dest, redirectsLeft = 5) {
  return new Promise(async (resolve, reject) => {
    let u;
    try { u = new URL(urlStr); await assertPublicUrl(u); } catch (e) { return reject(e); }
    const lib = u.protocol === 'https:' ? https : http;
    const req = lib.get(u, { headers: { 'User-Agent': 'Mozilla/5.0 (A4AutoEditor/3.0)' }, timeout: FETCH_TIMEOUT }, resp => {
      if ([301, 302, 303, 307, 308].includes(resp.statusCode) && resp.headers.location) {
        resp.resume();
        if (redirectsLeft <= 0) return reject(new Error('Too many redirects'));
        const next = new URL(resp.headers.location, u).toString();
        return resolve(downloadHttp(next, dest, redirectsLeft - 1));
      }
      if (resp.statusCode !== 200) { resp.resume(); return reject(new Error('Download failed: HTTP ' + resp.statusCode)); }
      const out = fs.createWriteStream(dest);
      let bytes = 0;
      const expected = parseInt(resp.headers['content-length'] || '', 10) || 0;
      resp.on('data', c => { bytes += c.length; if (bytes > MAX_FETCH) { req.destroy(new Error('File too large (max 2GB — is se badi file Drive/Dropbox par rakho aur uska link do)')); } });
      resp.pipe(out);
      out.on('finish', () => out.close(() => {
        // Server ne poori file bheje baghair connection band kar di (truncated
        // download) — aadhi file ko video samajh kar aage mat badhao.
        if (expected > 0 && bytes < expected) { try { fs.unlinkSync(dest); } catch {} return reject(new Error('Download adhoora reh gaya: ' + bytes + '/' + expected + ' bytes mile — connection beech mein toot gaya, dobara try karo')); }
        resolve({ bytes, contentType: resp.headers['content-type'] || '' });
      }));
      out.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('Download timed out (120s)')));
    req.on('error', reject);
  });
}
function extractDriveId(urlStr) {
  const s = String(urlStr || '');
  let m = s.match(/drive\.google\.com\/file\/d\/([a-zA-Z0-9_-]{10,})/);
  if (m) return m[1];
  m = s.match(/[?&]id=([a-zA-Z0-9_-]{10,})/);
  if (m && /drive\.(usercontent\.)?google\.com/.test(s)) return m[1];
  return null;
}
function isDriveFolder(urlStr) { return /drive\.google\.com\/drive\/folders\//.test(String(urlStr || '')); }
// Dropbox share link -> seedha download link (dl.dropboxusercontent.com).
// /s/ aur /scl/fi/ file links; /sh/ aur /scl/fo/ folder links hain.
function normalizeDropboxUrl(urlStr) {
  const s = String(urlStr || '').trim();
  const m = s.match(/^https?:\/\/(?:www\.)?dropbox\.com\/(scl\/fi\/[^?#]+|s\/[^?#]+)/i);
  if (m) {
    let rlkey = '';
    try { const q = new URL(s).searchParams.get('rlkey'); if (q) rlkey = '?rlkey=' + encodeURIComponent(q); } catch {}
    return 'https://dl.dropboxusercontent.com/' + m[1] + rlkey;
  }
  if (/^https?:\/\/dl\.dropboxusercontent\.com\//i.test(s)) return s;
  return null;
}
function isDropboxUrl(urlStr) { return /dropbox\.com|dropboxusercontent\.com/i.test(String(urlStr || '')); }
function isDropboxFolder(urlStr) { return /dropbox\.com\/(sh|scl\/fo)\//.test(String(urlStr || '')); }
function detectSourceType(urlStr) {
  const s = String(urlStr || '');
  let host = '';
  try { host = new URL(s).hostname.toLowerCase(); } catch { return 'invalid'; }
  if (/(^|\.)youtube\.com$/.test(host) || host === 'youtu.be' || /(^|\.)youtube-nocookie\.com$/.test(host)) return 'youtube';
  if (host === 'drive.google.com' || host === 'drive.usercontent.google.com') return 'drive';
  if (host === 'dropbox.com' || host === 'www.dropbox.com' || host === 'dl.dropboxusercontent.com') return 'dropbox';
  return 'direct';
}
// Parse Google Drive's virus-scan confirm form (action + hidden inputs) from an HTML interstitial.
function parseDriveConfirm(html) {
  const form = html.match(/<form[^>]+id="download-form"[^>]+action="([^"]+)"/i) || html.match(/<form[^>]+action="(https:\/\/drive\.usercontent\.google\.com\/download[^"]*)"/i);
  if (!form) {
    const link = html.match(/href="(\/uc\?export=download[^"]*confirm=[^"]*)"/i);
    return link ? 'https://drive.google.com' + link[1].replace(/&amp;/g, '&') : null;
  }
  const action = form[1].replace(/&amp;/g, '&');
  const inputs = {};
  for (const im of html.matchAll(/<input[^>]+name="([^"]+)"[^>]+value="([^"]*)"/gi)) inputs[im[1]] = im[2];
  const q = new URLSearchParams(inputs).toString();
  return q ? action + (action.includes('?') ? '&' : '?') + q : action;
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
// Download ke aarzi (transient) errors — in par ek baar dobara try karna faida deta hai.
function isTransientDownloadError(e) {
  const m = String((e && e.message) || e || '').toLowerCase();
  return /timed out|timeout|econnreset|econnaborted|socket hang up|eai_again|enotfound|epipe|adhoora|incomplete|http 5\d\d|http 429/.test(m);
}
// File ke pehle bytes padho (poori file load kiye baghair).
function readHeadBuf(file, n) {
  try { const fd = fs.openSync(file, 'r'); const size = fs.fstatSync(fd).size; const b = Buffer.alloc(Math.min(n, size)); fs.readSync(fd, b, 0, b.length, 0); fs.closeSync(fd); return b; } catch { return Buffer.alloc(0); }
}
// Kya file asal mein ek HTML page hai (video ki jagah Drive/Dropbox ne page bhej diya)?
function isHtmlBuffer(buf) {
  const s = buf.slice(0, 2048).toString('utf8').replace(/^\uFEFF/, '').trimStart();
  if (!/^</.test(s)) return false;
  return /<!doctype html|<html[\s>]|<head[\s>]|<body[\s>]/i.test(s);
}
// HTML page kis wajah se aaya — sign-in, quota, virus-scan ya confirm form?
// (Google ke sign-in page ka <title> aksar 700KB+ andar hota hai — 1MB tak padho.)
function classifyHtmlFile(file) {
  let txt = '';
  try { txt = fs.readFileSync(file).slice(0, 1024 * 1024).toString('utf8'); } catch {}
  const plain = txt.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
  if (/sign in to continue|Google Drive: Sign-in|accounts\.google\.com\/(v3\/signin|ServiceLogin)/i.test(txt) || /^sign in to continue/i.test(plain)) return { kind: 'signin', message: 'Google sign-in maang raha hai — ye file "Anyone with the link" share nahi hai' };
  if (/quota|download limit|too many (users|downloads)|exceeded your/i.test(plain)) return { kind: 'quota', message: 'is file ki download quota khatam ho gayi hai (bahut log download kar chuke) — thodi der baad dobara try karo' };
  if (/virus|can ?not be scanned|couldn.t be scanned|scan this file/i.test(plain)) return { kind: 'virusscan', message: 'Drive is file ko scan nahi kar saka (badi file) — Drive se "Download anyway" wala direct link do' };
  if (/download-form/i.test(txt)) return { kind: 'confirm', message: 'Drive ne confirm page bhej diya aur usay follow nahi kiya ja saka' };
  return { kind: 'html', message: 'Drive/Dropbox ne video ki jagah ek web page bhej diya' };
}
// Download ke baad, ffprobe se PEHLE check karo: file asal mein video hai ya HTML/khaali?
// Theek ho to null, warna saaf wajah (Hinglish) — taake "not a video" ki jagah asal baat likhe.
function downloadProblem(file, contentType) {
  let st; try { st = fs.statSync(file); } catch { return 'Downloaded file mil hi nahi — dobara try karo'; }
  if (!st.size || st.size < 1024) return 'Downloaded file khaali hai (0 bytes) — link/share check karo';
  const ct = String(contentType || '').toLowerCase();
  if (ct.includes('text/html') || ct.includes('application/xhtml+xml')) return classifyHtmlFile(file).message;
  if (isHtmlBuffer(readHeadBuf(file, 2048))) return classifyHtmlFile(file).message;
  return null;
}
// Aakhri error — file ka naam + saaf wajah + kya karna hai.
// (Fallback ke andar wala message bhi yahi format use karta hai — dohri
// wrapping na ho, is liye andar wala prefix/suffix pehle hata lo.)
function downloadFailedMessage(name, reason, shareHint) {
  let r = String(reason || 'video download nahi hui').slice(0, 400);
  r = r.replace(/^Video "[^"]*" download nahi hui:\s*/, '');
  r = r.replace(/\s*— Drive mein file ko "Anyone with the link" \(Viewer\) share karo ya doosri file try karo$/, '');
  r = r.replace(/\s*— Dropbox mein file ko "Anyone with the link" share karo ya doosri file try karo$/, '');
  return 'Video "' + name + '" download nahi hui: ' + r + ' — ' + (shareHint || 'Drive mein file ko "Anyone with the link" (Viewer) share karo ya doosri file try karo');
}
function runYtdlp(urlStr, outTemplate) {
  return new Promise(async (resolve, reject) => {
    if (!YTDLP_BIN) await detectYtdlpOnce();
    if (!YTDLP_BIN) return reject(new Error('yt-dlp is not installed on the server (needed for YouTube/page links)'));
    const args = ['-f', 'bestvideo[height<=720][ext=mp4]+bestaudio[ext=m4a]/bestvideo[height<=720]+bestaudio/best[height<=720][ext=mp4]/best[height<=720]',
      '--merge-output-format', 'mp4', '--no-playlist', '--socket-timeout', '30',
      '--retries', '3', '-o', outTemplate, urlStr];
    const p = spawn(YTDLP_BIN, args);
    let err = '';
    const killer = setTimeout(() => { p.kill('SIGKILL'); reject(new Error('yt-dlp timed out (120s)')); }, FETCH_TIMEOUT);
    p.stderr.on('data', d => { err = (err + d.toString()).slice(-3000); });
    p.on('error', e => { clearTimeout(killer); reject(e); });
    p.on('close', code => { clearTimeout(killer); code === 0 ? resolve() : reject(new Error('yt-dlp failed: ' + err.slice(-700))); });
  });
}
// Download any supported link into uploads/ and register it as a source.
async function fetchSource(urlStr) {
  const raw = String(urlStr || '').trim();
  if (!raw) throw new Error('No URL provided');
  let u; try { u = new URL(raw); } catch { throw new Error('That is not a valid URL'); }
  if (!['http:', 'https:'].includes(u.protocol)) throw new Error('Only http/https links are allowed');
  await assertPublicUrl(u);
  const type = detectSourceType(raw);
  const id = crypto.randomBytes(6).toString('hex');
  let filePath = null, originalName = null;

  if (type === 'youtube') {
    const tmpl = path.join(UPLOADS, id + '.%(ext)s');
    await runYtdlp(raw, tmpl);
    const found = fs.readdirSync(UPLOADS).find(f => f.startsWith(id + '.'));
    if (!found) throw new Error('yt-dlp finished but no file was downloaded');
    filePath = path.join(UPLOADS, found); originalName = found;
  } else if (type === 'dropbox') {
    // Single video: fetchDropbox ka proven file-link rasta (dl=1 direct download).
    // Folder link yahan nahi — campaign flow mein fetchDropbox folder zip use karta hai.
    if (isDropboxFolder(raw)) throw new Error('That is a Dropbox FOLDER link — share a single file link instead (campaign ke liye folder link alag se support hai)');
    const db = await fetchDropbox(raw, 'single-' + id);
    if (!db.singlePath) throw new Error('That Dropbox link did not give a video file');
    filePath = db.singlePath; originalName = decodeURIComponent(path.basename(new URL(raw).pathname) || 'dropbox-video.mp4');
  } else if (type === 'drive') {
    if (isDriveFolder(raw)) throw new Error('That is a Drive FOLDER link — please share a single public FILE link instead');
    const fid = extractDriveId(raw);
    if (!fid) throw new Error('Could not find a file ID in that Drive link');
    const tmp = path.join(UPLOADS, id + '.bin');
    // Drive kabhi kabhi video ki jagah HTML page bhejta hai (virus-scan confirm,
    // sign-in, quota). Confirm form ko 3 baar tak follow karo; phir bhi HTML
    // aaye to saaf wajah ke saath fail karo — HTML ko video samajh kar aage mat badhao.
    let driveUrl = `https://drive.google.com/uc?export=download&confirm=t&id=${fid}`;
    let driveProblem = null;
    for (let step = 0; step < 3; step++) {
      const info = await downloadHttp(driveUrl, tmp);
      driveProblem = downloadProblem(tmp, info.contentType);
      if (!driveProblem) break;
      const html = fs.readFileSync(tmp).toString('utf8');
      const real = parseDriveConfirm(html);
      if (!real) { try { fs.unlinkSync(tmp); } catch {} throw new Error(downloadFailedMessage('drive-' + fid, driveProblem)); }
      driveUrl = real;
    }
    if (driveProblem) { try { fs.unlinkSync(tmp); } catch {} throw new Error(downloadFailedMessage('drive-' + fid, driveProblem)); }
    filePath = tmp; originalName = 'drive-' + fid;
  } else {
    // direct: a real video file URL, or a page yt-dlp understands
    const urlExt = (path.extname(u.pathname) || '').toLowerCase();
    if (VIDEO_EXTS.includes(urlExt)) {
      filePath = path.join(UPLOADS, id + urlExt);
      const info = await downloadHttp(raw, filePath);
      const problem = downloadProblem(filePath, info.contentType);
      if (problem) { try { fs.unlinkSync(filePath); } catch {} throw new Error(downloadFailedMessage(path.basename(u.pathname) || 'video', problem)); }
      originalName = path.basename(u.pathname);
    } else if (YTDLP_BIN) {
      const tmpl = path.join(UPLOADS, id + '.%(ext)s');
      try {
        await runYtdlp(raw, tmpl);
        const found = fs.readdirSync(UPLOADS).find(f => f.startsWith(id + '.'));
        if (!found) throw new Error('no file downloaded');
        filePath = path.join(UPLOADS, found); originalName = found;
      } catch (e) {
        // fall back to a plain fetch (maybe it is a file behind a friendly URL)
        filePath = path.join(UPLOADS, id + '.mp4');
        try {
          const info = await downloadHttp(raw, filePath);
          const problem = downloadProblem(filePath, info.contentType);
          if (problem) { try { fs.unlinkSync(filePath); } catch {} throw new Error(downloadFailedMessage(path.basename(u.pathname) || 'video', problem)); }
          originalName = path.basename(u.pathname) || 'video.mp4';
        } catch (err) { if (String(err.message || '').includes('download nahi hui')) throw err; throw e; }
      }
    } else {
      filePath = path.join(UPLOADS, id + '.mp4');
      const info = await downloadHttp(raw, filePath);
      const problem = downloadProblem(filePath, info.contentType);
      if (problem) { try { fs.unlinkSync(filePath); } catch {} throw new Error(downloadFailedMessage(path.basename(u.pathname) || 'video', problem)); }
      originalName = path.basename(u.pathname) || 'video.mp4';
    }
  }
  const st = fs.statSync(filePath);
  if (st.size > MAX_FETCH) { fs.unlinkSync(filePath); throw new Error('File bahut badi hai (2 GB se zyada) — Drive/Dropbox link se do, seedha upload 2 GB tak hai'); }
  if (st.size < 1024) { fs.unlinkSync(filePath); throw new Error('Downloaded file is empty or not a video'); }
  const meta = await probe(filePath);
  if (!meta.width) { try { fs.unlinkSync(filePath); } catch {} throw new Error('Downloaded file is not a real video (ffprobe found no video stream)'); }
  // Normalize extension for the drive .bin case
  if (filePath.endsWith('.bin')) { const np = path.join(UPLOADS, id + '.mp4'); fs.renameSync(filePath, np); filePath = np; }
  const rec = { id, path: filePath, filename: path.basename(filePath), originalName, type, url: raw, meta };
  sources.set(id, rec);
  return rec;
}

// ---------------- V3: Whisper speech-to-text (only when OPENAI_API_KEY is set) ----------------
function httpsPostJson(hostname, pathName, headers, bodyBuf) {
  return new Promise((resolve, reject) => {
    const req = https.request({ hostname, path: pathName, method: 'POST', headers, timeout: 120000 }, resp => {
      const chunks = []; resp.on('data', c => chunks.push(c));
      resp.on('end', () => { const txt = Buffer.concat(chunks).toString('utf8');
        if (resp.statusCode !== 200) return reject(new Error('Whisper API HTTP ' + resp.statusCode + ': ' + txt.slice(0, 300)));
        try { resolve(JSON.parse(txt)); } catch { reject(new Error('Whisper API returned invalid JSON')); } });
    });
    req.on('timeout', () => req.destroy(new Error('Whisper API timed out')));
    req.on('error', reject);
    req.write(bodyBuf); req.end();
  });
}
async function whisperTranscribe(inputPath, jobId) {
  const key = process.env.OPENAI_API_KEY;
  if (!key) return null;
  const wav = path.join(TMP, 'whisper-' + jobId + '.wav');
  await run('ffmpeg', ['-y', '-i', inputPath, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', wav]);
  const boundary = '----A4Form' + crypto.randomBytes(8).toString('hex');
  const audio = fs.readFileSync(wav);
  const head = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="audio.wav"\r\nContent-Type: audio/wav\r\n\r\n`);
  const tail = Buffer.from(`\r\n--${boundary}\r\nContent-Disposition: form-data; name="model"\r\n\r\nwhisper-1\r\n--${boundary}\r\nContent-Disposition: form-data; name="response_format"\r\n\r\nverbose_json\r\n--${boundary}--\r\n`);
  const body = Buffer.concat([head, audio, tail]);
  const j = await httpsPostJson('api.openai.com', '/v1/audio/transcriptions',
    { Authorization: 'Bearer ' + key, 'Content-Type': 'multipart/form-data; boundary=' + boundary, 'Content-Length': body.length }, body);
  try { fs.unlinkSync(wav); } catch {}
  return j;
}
// Caption chunks: timed pieces of text burned in one at a time (active chunk = highlighted).
function chunksFromText(text, startT, endT, perChunk = 3) {
  const words = String(text || '').replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  if (!words.length || endT <= startT) return [];
  const groups = [];
  for (let i = 0; i < words.length; i += perChunk) groups.push(words.slice(i, i + perChunk).join(' '));
  const span = (endT - startT) / groups.length;
  return groups.map((g, i) => ({ text: g, start: startT + i * span, end: startT + (i + 1) * span }));
}
function chunksFromWhisper(j, timeScale) {
  const segs = (j && j.segments) || [];
  const chunks = [];
  for (const s of segs) {
    const words = String(s.text || '').trim().split(/\s+/).filter(Boolean);
    for (let i = 0; i < words.length; i += 3) {
      const frac = i / Math.max(1, words.length), frac2 = Math.min(1, (i + 3) / Math.max(1, words.length));
      chunks.push({ text: words.slice(i, i + 3).join(' '), start: (s.start + (s.end - s.start) * frac) * timeScale, end: (s.start + (s.end - s.start) * frac2) * timeScale });
    }
  }
  return chunks;
}
// Build the drawtext filters for the plan's captions (output-timeline seconds).
function captionFilters(plan, chunks, W) {
  const cap = plan.caption;
  const fontOpt = cap.fontFile ? `fontfile='${cap.fontFile}':` : (FONT ? `fontfile='${FONT}':` : '');
  let size = Math.round(W * (CAPTION_SIZES[cap.size] || 0.06));
  let color = CAPTION_COLORS[cap.color] || 'white';
  let extra = 'borderw=4:bordercolor=black:shadowcolor=black@0.5:shadowx=2:shadowy=2';
  if (cap.style === 'glow') extra = `borderw=2:bordercolor=black:shadowcolor=${color}@0.9:shadowx=0:shadowy=0`;
  else if (cap.style === 'box') extra = 'borderw=2:bordercolor=black:box=1:boxcolor=black@0.55:boxborderw=14';
  else if (cap.style === 'horror') { color = '0xFF2222'; size = Math.round(size * 1.25); extra = 'borderw=5:bordercolor=black:shadowcolor=black@0.8:shadowx=3:shadowy=3'; }
  const yBase = cap.pos === 'center' ? '(h-text_h)/2' : 'h*0.84';
  return chunks.map((c, ci) => {
    const t = escapeDrawtext(c.text.toUpperCase().slice(0, 80));
    if (cap.color === 'multi' && cap.style !== 'horror') color = CAPTION_PALETTE[ci % CAPTION_PALETTE.length];
    const S = c.start.toFixed(2), E = c.end.toFixed(2);
    // Animated text: each chunk slides up + fades in over its first 0.25s (pop-in)
    const slide = `40*(1-min(max((t-${S})/0.25\\,0)\\,1))`;
    const y = `${yBase}+${slide}`;
    const alpha = `if(lt(t-${S}\\,0.25)\\,(t-${S})/0.25\\,1)`;
    return `drawtext=${fontOpt}text='${t}':fontsize=${size}:fontcolor=${color}:${extra}:alpha='${alpha}':x=(w-text_w)/2:y=${y}:enable='between(t\\,${S}\\,${E})'`;
  });
}


// V5: one-line multi-color title card (har word ka alag color) as a transparent PNG.
async function makeTitlePng(text, W, jobId) {
  const mono = resolveFontFile('dejavu-mono');
  if (!mono) return null;
  const words = String(text || '').toUpperCase().replace(/[^A-Z0-9 \-']/g, '').split(/\s+/).filter(Boolean).slice(0, 6);
  if (!words.length) return null;
  const line = words.join(' ');
  let fs = Math.round(W * 0.078);
  const charW = f => f * 0.602;
  while (line.length * charW(fs) > W * 0.94 && fs > 20) fs -= 2;
  const H = Math.round(fs * 2.0);
  const totalW = line.length * charW(fs);
  let x = Math.round((W - totalW) / 2);
  const colors = ['yellow', 'cyan', '0xFF6EC7', 'white', '0x39FF14', 'orange'];
  const filters = [];
  words.forEach((w, i) => {
    filters.push(`drawtext=fontfile='${mono}':text='${escapeDrawtext(w)}':fontsize=${fs}:fontcolor=${colors[i % colors.length]}:borderw=3:bordercolor=black:shadowcolor=black@0.6:shadowx=2:shadowy=2:x=${x}:y=(h-text_h)/2`);
    x += (w.length + 1) * charW(fs);
  });
  const out = path.join(TMP, 'title-' + jobId + '.png');
  await run('ffmpeg', ['-y', '-f', 'lavfi', '-i', `color=c=black:s=${W}x${H}`, '-vf', filters.join(',') + ",format=rgba,geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='max(max(r(X,Y),g(X,Y)),b(X,Y))'", '-frames:v', '1', out]);
  return out;
}
// ---------------- Generated SFX track ----------------
// Synthesizes whoosh (filtered noise sweep), bass hit (55Hz decay), riser
// (rising tone) with lavfi sources, delays them to the cut point, mixes to wav.
async function makeSfx(plan, cutAt, totalDur, outWav) {
  const parts = []; const inputs = [];
  const add = (srcArgs, filter, label) => { inputs.push(...srcArgs); parts.push(`${filter}[${label}]`); };
  let n = 0;
  if (plan.sfxWhoosh) { const d = Math.max(0, cutAt - 0.3); add(['-f', 'lavfi', '-i', `anoisesrc=color=pink:duration=0.7:amplitude=0.7`],
    `[${n}:a]bandpass=f=900:width_type=o:w=2,afade=t=in:st=0:d=0.3,afade=t=out:st=0.4:d=0.3,adelay=${Math.round(d * 1000)}:all=1,volume=0.8`, 's' + n); n++; }
  if (plan.sfxHit) { add(['-f', 'lavfi', '-i', `sine=frequency=55:duration=0.6`],
    `[${n}:a]volume='0.9*exp(-5*t)':eval=frame,adelay=${Math.round(cutAt * 1000)}:all=1`, 's' + n); n++; }
  if (plan.sfxRiser) { const d = Math.max(0, cutAt - 1); add(['-f', 'lavfi', '-i', `aevalsrc='0.35*sin(2*PI*(220+500*t)*t)':duration=1`],
    `[${n}:a]afade=t=in:st=0:d=0.9,adelay=${Math.round(d * 1000)}:all=1`, 's' + n); n++; }
  if (!n) return null;
  const labels = Array.from({ length: n }, (_, i) => '[s' + i + ']').join('');
  const fc = parts.join(';') + `;${labels}amix=inputs=${n}:duration=longest:normalize=0,atrim=0:${totalDur.toFixed(2)},asetpts=PTS-STARTPTS[aout]`;
  await run('ffmpeg', ['-y', ...inputs, '-filter_complex', fc, '-map', '[aout]', '-c:a', 'pcm_s16le', outWav]);
  return outWav;
}

// ---------------- Render ----------------
// 720p output (user decision 2026-12-04: free option, reliable) — 1080x1920 par ek render
// ~400MB RSS leta tha aur live container (~512MB) mein panel server ke saath OOM ho jata tha;
// 720x1280 par frame buffers ~56% chhote, ffmpeg ~200MB, container mein fit hota hai.
// FORMATS — render output resolution: 720p for all formats (9:16 vertical default).
const FORMATS = { '9:16': [720, 1280], '16:9': [1280, 720], '1:1': [720, 720] };
const jobs = new Map();

// RENDER QUEUE — ek waqt mein sirf ek ffmpeg render. Ek render 1080p par ~400MB RSS leta tha
// (1080x1920 HEVC source + heavy filter chain, locally measure kiya); do parallel renders
// chhote Railway trial container ko OOM kar ke restart kar dete hain aur beech ki campaign
// marr jati hai. 720p output par ek render ~200MB leta hai. Downloads parallel rehte hain — sirf render serialize hota hai, isliye
// campaigns thodi slow ho sakti hain lekin complete hongi. Restart par queue reset (in-memory).
let renderChain = Promise.resolve();
function runJobLocked(job, inputPath) {
  const task = renderChain.then(() => runJob(job, inputPath));
  renderChain = task.then(() => {}, () => {});
  return task;
}

async function runJob(job, inputPath) {
  job.status = 'processing';
  try {
    const meta = await probe(inputPath);
    const [W, H] = FORMATS[job.format] || FORMATS['9:16'];
    const startOffset = Math.max(0, Math.min(job.startOffset || 0, Math.max(0, (meta.duration || 0) - (job.duration + 2))));
    job.usedStartOffset = startOffset;
    const duration = Math.min(job.duration, Math.max(1, (meta.duration || job.duration) - startOffset));
    const plan = job.plan;
    const cutAt = plan.hardCutAt !== null ? Math.min(plan.hardCutAt, duration - 1.6) : null;
    const useCut = plan.threeDCut && cutAt !== null && cutAt > 1 && duration > cutAt + 1.5;
    const rampActive = !!(plan.speedRamp && !plan.slowMo && !plan.fast && !useCut);
    const speedF = plan.slowMo ? 1.333 : plan.fast ? 0.8 : rampActive ? 0.85 : 1;
    const effDur = duration * speedF;
    const cutT = (cutAt !== null && cutAt > 0) ? parseFloat((cutAt * speedF).toFixed(2)) : null;
    const rampD1 = (duration * 0.4).toFixed(2), rampD2 = (duration * 0.7).toFixed(2);

    // --- SFX first (so main render can mix it; also guarantees an audio track) ---
    let sfxPath = null;
    if (plan.sfx) {
      try { sfxPath = await makeSfx(plan, (cutAt !== null && cutAt > 0) ? cutAt : Math.min(3, effDur / 2), effDur + 1, path.join(TMP, 'sfx-' + job.id + '.wav')); }
      catch (e) { job.sfxError = String(e.message).slice(0, 300); sfxPath = null; }
    }

    // --- V3 captions: resolve the timed chunks (output timeline) ---
    let captionChunks = [];
    if (plan.captions) {
      const cap = plan.caption;
      const capEnd = Math.max(1, effDur * 0.8);
      if (cap.mode === 'whisper') {
        if (process.env.OPENAI_API_KEY && meta.hasAudio) {
          try {
            const j = await whisperTranscribe(inputPath, job.id);
            captionChunks = chunksFromWhisper(j, effDur / Math.max(0.1, duration));
            if (captionChunks.length) plan.steps.push(`Captions: Whisper speech-to-text — ${captionChunks.length} chunks transcribed from the audio`);
          } catch (e) { job.captionError = String(e.message).slice(0, 300); }
        }
        if (!captionChunks.length) {
          const why = !process.env.OPENAI_API_KEY ? 'Whisper key not set — used title captions'
            : (!meta.hasAudio ? 'Whisper: source has no audio — used title captions' : 'Whisper unavailable — used title captions');
          job.captionNote = why; plan.steps.push('Captions: ' + why);
          captionChunks = chunksFromText(cap.text || plan.title || '', 0.2, capEnd);
        }
      } else {
        captionChunks = chunksFromText(cap.text || plan.title || '', 0.2, capEnd);
        if (!captionChunks.length) { job.captionNote = 'Captions on, but no title/custom text was provided — nothing to burn in'; plan.steps.push('Captions: ' + job.captionNote); }
      }
      job.captionChunks = captionChunks.length;
    }

    // --- Video filter chain (common part) ---
    const common = ['fps=30'];
    const needRoom = plan.motion !== 'none' || plan.zoom || plan.rotate3d;
    const zw = needRoom ? Math.round(W * 1.6) : W, zh = needRoom ? Math.round(H * 1.6) : H;
    common.push(`scale=${zw}:${zh}:force_original_aspect_ratio=increase`, `crop=${zw}:${zh}`);
    if (plan.motion !== 'none' || plan.zoom) {
      common.push(zoomFilter(plan, duration, W, H));
    } else common.push(`scale=${W}:${H}`);
    if (plan.rotate3d) {
      // Slow 3D-feel turn: gentle oscillating rotate on an oversized canvas, then crop back
      common.push(`rotate=a='0.06*sin(2*PI*t/7)':ow=${W}:oh=${H}:c=black`);
    }
    if (plan.slowMo) common.push('setpts=1.333*PTS');
    if (plan.fast) common.push('setpts=0.8*PTS');
    if (plan.cinematic) common.push(plan.horror ? 'eq=contrast=1.25:saturation=0.75:brightness=-0.06' : 'eq=contrast=1.15:saturation=1.25:brightness=0.02', 'vignette=PI/5');
    else if (plan.vignette) common.push('vignette=PI/5');
    if (plan.sharpen) common.push('unsharp=5:5:1.0:5:5:0.0');
    if (plan.glitch) common.push(glitchFilter(cutT));
    if (plan.grain) common.push('noise=alls=12:allf=t');

    const post = [];
    if (plan.title) {
      const t = escapeDrawtext(plan.title.toUpperCase().slice(0, 60));
      const fontOpt = FONT ? `fontfile='${FONT}':` : '';
      const size = Math.round(W * 0.075);
      post.push(`drawtext=${fontOpt}text='${t}':fontsize=${size}:fontcolor=white:borderw=3:bordercolor=black:shadowcolor=black@0.6:shadowx=3:shadowy=3:box=1:boxcolor=black@0.35:boxborderw=18:alpha='if(lt(t\\,0.3)\\,t/0.3\\,1)':x=(w-text_w)/2:y=h*0.12+46*(1-min(t/0.35\\,1))-8*sin(min(t/0.35\\,1)*3.14159):enable='between(t\\,0\\,${plan.titleSeconds})'`);
    }
    if (plan.flash) {
      if (cutT !== null) post.push(`drawbox=x=0:y=0:w=iw:h=ih:color=white@0.75:t=fill:enable='between(t\\,${cutT}\\,${(cutT + 0.09).toFixed(2)})'`);
      else post.push(`drawbox=x=0:y=0:w=iw:h=ih:color=white@0.75:t=fill:enable='between(t\\,0\\,0.08)'`);
    }
    if (plan.shake) {
      if (cutT !== null) post.push(`rotate=a='if(between(t\\,${cutT}\\,${(cutT + 0.25).toFixed(2)})\\,0.02*sin(40*t)\\,0)':ow=${W}:oh=${H}:c=black`);
      else post.push(`rotate=a='0.008*sin(38*t)':ow=${W}:oh=${H}:c=black`);
    }
    if (captionChunks.length) post.push(...captionFilters(plan, captionChunks, W));
    post.push('fade=t=in:st=0:d=0.4', `fade=t=out:st=${Math.max(0, effDur - 0.5).toFixed(2)}:d=0.5`, 'format=yuv420p');

    let fc;
    if (useCut) {
      const c = cutAt, half = 0.25, transDur = 0.5;
      const off = Math.max(0, c + half - transDur);
      fc = `[0:v]${common.join(',')}[vb];[vb]split=2[sa][sb];` +
           `[sa]trim=end=${(c + half).toFixed(2)},setpts=PTS-STARTPTS[va];` +
           `[sb]trim=start=${(c - half).toFixed(2)},setpts=PTS-STARTPTS[vb2];` +
           `[va][vb2]xfade=transition=${plan.xfade}:duration=${transDur}:offset=${off.toFixed(2)}[vx];` +
           `[vx]${post.join(',')}[vout]`;
    } else if (rampActive) {
      // Velocity ramp: 0–40% normal, 40–70% at 2x (setpts 0.5), 70–100% normal
      fc = `[0:v]${common.join(',')}[vpre];[vpre]split=3[rp1][rp2][rp3];` +
           `[rp1]trim=end=${rampD1},setpts=PTS-STARTPTS[rs1];` +
           `[rp2]trim=start=${rampD1}:end=${rampD2},setpts=0.5*(PTS-STARTPTS)[rs2];` +
           `[rp3]trim=start=${rampD2},setpts=PTS-STARTPTS[rs3];` +
           `[rs1][rs2][rs3]concat=n=3:v=1:a=0[vmid];[vmid]${post.join(',')}[vout]`;
    } else {
      fc = `[0:v]${[...common, ...post].join(',')}[vout]`;
    }
    // Audio graph
    const audioParts = [];
    let audioMap = null;
    const replaceAudio = !!(job.replaceAudioPath && fs.existsSync(job.replaceAudioPath));
    const audioIdx = replaceAudio ? 1 : null;
    const sfxIdx = replaceAudio ? 2 : 1;
    const hasMainAudio = replaceAudio || meta.hasAudio;
    if (replaceAudio) {
      // Official campaign audio applied over the video (source audio replaced)
      audioParts.push(`[${audioIdx}:a]atrim=0:${effDur.toFixed(2)},asetpts=PTS-STARTPTS,loudnorm=I=-16:TP=-1.5:LRA=11[aorig]`);
      job.audioApplied = true;
    } else if (meta.hasAudio) {
      if (rampActive) {
        audioParts.push(`[0:a]asplit=3[ap1][ap2][ap3];[ap1]atrim=end=${rampD1},asetpts=PTS-STARTPTS[aa1];[ap2]atrim=start=${rampD1}:end=${rampD2},asetpts=PTS-STARTPTS,atempo=2.0[aa2];[ap3]atrim=start=${rampD2},asetpts=PTS-STARTPTS[aa3];[aa1][aa2][aa3]concat=n=3:v=0:a=1,loudnorm=I=-16:TP=-1.5:LRA=11[aorig]`);
      } else {
        const af = []; if (plan.slowMo) af.push('atempo=0.75'); if (plan.fast) af.push('atempo=1.25'); af.push('loudnorm=I=-16:TP=-1.5:LRA=11');
        audioParts.push(`[0:a]${af.join(',')}[aorig]`);
      }
    }
    if (sfxPath) audioParts.push(`[${sfxIdx}:a]volume=0.9[asfx]`);
    if (hasMainAudio && sfxPath) { audioParts.push('[aorig][asfx]amix=inputs=2:duration=first:normalize=0[aout]'); audioMap = '[aout]'; }
    else if (hasMainAudio) { audioMap = '[aorig]'; }
    else if (sfxPath) { audioMap = '[asfx]'; }
    if (audioParts.length) fc += ';' + audioParts.join(';');
    const maps = ['-map', '[vout]']; if (audioMap) maps.push('-map', audioMap);

    const outName = `edited-${job.id}.mp4`; const outPath = path.join(OUTPUTS, outName);
    const args = ['-y'];
    if (startOffset > 0) args.push('-ss', startOffset.toFixed(2));
    args.push('-i', inputPath);
    if (replaceAudio) { const aStart = Math.max(0, job.replaceAudioStart || 0); if (aStart > 0) args.push('-ss', aStart.toFixed(2)); args.push('-i', job.replaceAudioPath); }
    if (sfxPath) args.push('-i', sfxPath);
    args.push('-filter_complex', fc, ...maps, '-t', effDur.toFixed(2), '-c:v', 'libx264', '-threads', '2', '-preset', 'veryfast', '-crf', '20');
    if (job.bitrateCap) args.push('-maxrate', job.bitrateCap, '-bufsize', '16M');
    if (audioMap) args.push('-c:a', 'aac', '-b:a', '160k');
    args.push('-movflags', '+faststart', outPath);
    job.ffmpegFilter = fc;
    await run('ffmpeg', args);
    // V5: multi-color animated title overlay (second pass; failure keeps main render)
    if (job.multiColorTitle) {
      try {
        const png = await makeTitlePng(job.multiColorTitle, W, job.id);
        if (png) {
          const tmpOut = path.join(TMP, 'titled-' + job.id + '.mp4');
          const ofc = `[1:v]fade=t=in:st=0:d=0.3:alpha=1[tp];[0:v][tp]overlay=x=0:y='main_h*0.07+30*(1-min(n/12\\,1))':enable='between(t\\,0\\,2.6)'[v]`;
          const oargs = ['-y', '-i', outPath, '-loop', '1', '-t', '3', '-i', png, '-filter_complex', ofc, '-map', '[v]'];
          if (audioMap) oargs.push('-map', '0:a', '-c:a', 'copy');
          oargs.push('-c:v', 'libx264', '-threads', '2', '-preset', 'veryfast', '-crf', '20');
          if (job.bitrateCap) oargs.push('-maxrate', job.bitrateCap, '-bufsize', '16M');
          oargs.push('-movflags', '+faststart', tmpOut);
          await run('ffmpeg', oargs);
          fs.renameSync(tmpOut, outPath);
          job.multiColorTitleApplied = true;
        }
      } catch (e) { job.titleError = String(e.message).slice(0, 200); }
    }
    const st = fs.statSync(outPath);
    job.status = 'done'; job.output = '/outputs/' + outName; job.outputSize = st.size;
    job.outputMeta = await probe(outPath);
    job.usedThreeDCut = !!useCut; job.usedRamp = !!rampActive; job.sfxMixed = !!sfxPath;
  } catch (e) {
    job.status = 'error'; job.error = String(e.message || e).slice(0, 1500);
  }
}

// ---------------- V4: CAMPAIGN MODE (Brief + Drive -> ready-to-post pack) ----------------
// Reads a campaign brief the way the WhatsApp workflow does:
//  - Artist Influence / ClipCash briefs (creatorbrief.artistinfluence.com):
//    read through the site's own public brief data (campaigns.publicBrief),
//    which gives the EXACT artist, song, hashtags, tags, caption, official
//    TikTok + Instagram audio links with their start times, edit types,
//    do/don't lists and the Drive folder's video list with download links.
//  - Any other brief link: the page text is fetched and parsed.
//  - Pasted brief text: parsed the same way.
// Then it downloads the Drive folder videos (or one uploaded / linked video),
// renders one edit per video (hook in first 2s, hard 3D cut at the brief's
// cut point, on-screen song title, captions, SFX, effects) and builds the
// posting pack per video: separate Title (copy button), Music line with the
// official audio link + start-end timing (button opens the audio page),
// and ONE copy-paste Caption block (caption + hashtags + tags together).
const briefs = new Map();       // briefId -> normalized brief
const campaignJobs = new Map(); // campaignId -> campaign record

function fmtTime(s) { s = Math.max(0, Math.round(Number(s) || 0)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); }
function fmtTimeWords(s) { s = Math.max(0, Math.round(Number(s) || 0)); const m = Math.floor(s / 60), r = s % 60; return m > 0 ? (m + ' minute ' + r + ' second') : (r + ' second'); }
function fetchTextUrl(urlStr, maxBytes = 3 * 1024 * 1024, redirectsLeft = 5) {
  return new Promise(async (resolve, reject) => {
    let u; try { u = new URL(urlStr); await assertPublicUrl(u); } catch (e) { return reject(e); }
    const lib = u.protocol === 'https:' ? https : http;
    const req = lib.get(u, { headers: { 'User-Agent': 'Mozilla/5.0 (A4AutoEditor/4.0)', 'Accept': 'application/json,text/html,*/*' }, timeout: FETCH_TIMEOUT }, resp => {
      if ([301, 302, 303, 307, 308].includes(resp.statusCode) && resp.headers.location) {
        resp.resume(); if (redirectsLeft <= 0) return reject(new Error('Too many redirects'));
        return resolve(fetchTextUrl(new URL(resp.headers.location, u).toString(), maxBytes, redirectsLeft - 1));
      }
      if (resp.statusCode !== 200) { resp.resume(); return reject(new Error('Fetch failed: HTTP ' + resp.statusCode)); }
      const chunks = []; let bytes = 0;
      resp.on('data', c => { bytes += c.length; if (bytes > maxBytes) { req.destroy(new Error('Page too large')); } else chunks.push(c); });
      resp.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      resp.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('Fetch timed out')));
    req.on('error', reject);
  });
}
function stripHtml(html) {
  return String(html || '').replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&nbsp;/g, ' ').replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ').trim();
}
// Parse any brief TEXT into the normalized shape (used for generic links + paste).
function parseBriefText(text, sourceUrl) {
  const t = String(text || '');
  const hashtags = [...new Set((t.match(/#[A-Za-z0-9_]+/g) || []))];
  const tags = [...new Set((t.match(/@[A-Za-z0-9_.]+/g) || []))];
  const urls = [...new Set((t.match(/https?:\/\/[^\s"'<>\]]+/g) || []).map(u => u.replace(/[.,)]+$/, '')))];
  const audios = [];
  for (const u of urls) {
    if (/instagram\.com\/reels\/audio\//i.test(u)) audios.push({ platform: 'Instagram', title: '', url: u, startSeconds: 0 });
    else if (/tiktok\.com\/music\//i.test(u)) audios.push({ platform: 'TikTok', title: '', url: u, startSeconds: 0 });
  }
  const driveUrl = urls.find(u => /drive\.google\.com\/drive\/folders\//.test(u)) || urls.find(u => /drive\.google\.com/.test(u)) || '';
  const cutM = t.match(/cut\s*(?:at|point)?\s*\+?\s*(\d+(?:\.\d+)?)\s*(?:s|sec|second)/i);
  const durM = t.match(/(\d{2,3})\s*(?:s|sec|seconds)\b/i);
  const lines = t.split(/[\n\r]+/).map(x => x.trim()).filter(Boolean);
  const captionBase = lines.filter(l => !/https?:\/\//.test(l) && !/#/.test(l) && l.length >= 8).sort((a, b) => b.length - a.length)[0] || '';
  return {
    source: sourceUrl ? 'link' : 'pasted-text', sourceUrl: sourceUrl || '', name: lines[0] ? lines[0].slice(0, 80) : 'Campaign', captionBase: captionBase.slice(0, 160),
    artist: '', songTitle: '', hashtags, tags, captionText: '', payout: null, endDate: '',
    driveUrl, audios, editTypes: [], doList: [], dontList: [], captionStarters: [],
    audioRule: '', creativeThesis: '', themes: [], folderItems: [],
    cutSeconds: cutM ? parseFloat(cutM[1]) : 3, durationSeconds: durM ? parseInt(durM[1]) : 20,
    rawText: t.slice(0, 20000),
  };
}
// Read an Artist Influence brief through its own public data endpoint.
async function fetchArtistInfluenceBrief(token) {
  const input = encodeURIComponent(JSON.stringify({ json: { token } }));
  const txt = await fetchTextUrl('https://creatorbrief.artistinfluence.com/api/trpc/campaigns.publicBrief?input=' + input, 6 * 1024 * 1024);
  const data = JSON.parse(txt);
  const root = data && data.result && data.result.data && data.result.data.json;
  if (!root || !root.campaign) throw new Error('Brief data not found — the link may be old or switched off');
  const c = root.campaign, g = root.guideline || {};
  const audios = (c.audios || []).filter(a => a && a.enabled !== false && a.url).map(a => ({
    platform: a.platform || '', title: (a.title || '').trim(), url: String(a.url).trim(),
    startSeconds: Number(a.startSeconds) || 0, clipLengthSeconds: Number(a.clipLengthSeconds) || 0,
    playbackUrl: a.audioPlaybackUrl ? (a.audioPlaybackUrl.startsWith('http') ? a.audioPlaybackUrl : 'https://creatorbrief.artistinfluence.com' + a.audioPlaybackUrl) : '',
  }));
  const folderItems = [];
  for (const f of (c.folderPreviews || [])) for (const it of (f.items || [])) {
    if (it && it.kind === 'video' && it.downloadUrl) folderItems.push({ id: it.id, name: it.name, folder: it.folder || '', downloadUrl: it.downloadUrl, openUrl: it.openUrl || '', durationSeconds: Number(it.durationSeconds) || 0 });
  }
  const ruleText = [g.audioRule || '', c.clientDirection || ''].join(' ');
  const cutM = ruleText.match(/\+?\s*(\d+(?:\.\d+)?)\s*[- ]?second/i);
  return {
    source: 'artist-influence', sourceUrl: 'https://creatorbrief.artistinfluence.com/brief/' + token,
    name: (c.name || '').trim(), artist: (c.artist || '').trim(), songTitle: (c.songTitle || '').trim(),
    hashtags: c.hashtags || [], tags: c.tags || [], captionText: (c.captionText || '').trim(),
    payout: c.payout != null ? c.payout : null, endDate: c.endDate || '',
    driveUrl: c.editRepoUrl || c.approvedContentDriveUrl || '',
    audios, editTypes: (g.editTypes || []).map(e => ({ title: e.title || '', onScreen: e.onScreen || '', howToMake: (e.howToMake || []).filter(Boolean) })),
    doList: g.doList || [], dontList: g.dontList || [], captionStarters: (g.captionStarters || []).filter(Boolean),
    audioRule: g.audioRule || '', creativeThesis: g.creativeThesis || c.clientDirection || '',
    themes: c.themes || [], folderItems,
    cutSeconds: cutM ? parseFloat(cutM[1]) : 3, durationSeconds: 20, rawText: '',
  };
}
// ---------------- Brief reader: HAR link type ----------------
// Brief sirf website link nahi hota — Google Doc, Drive file, Dropbox file,
// seedhi .txt/.md file, Creator Influence page — sab se requirements padhni hain.
function extractGoogleDocId(urlStr) {
  const m = String(urlStr || '').match(/docs\.google\.com\/document\/d\/([a-zA-Z0-9_-]{10,})/);
  return m ? m[1] : null;
}
function looksLikeHtmlPage(txt) { return /^\s*<!doctype html|<html[\s>]/i.test(String(txt || '').trimStart()); }
// Drive file (Google Doc ya text file) se brief text nikalo.
async function fetchDriveBriefText(urlStr) {
  const docId = extractGoogleDocId(urlStr);
  if (docId) {
    const txt = await fetchTextUrl('https://docs.google.com/document/d/' + docId + '/export?format=txt', 6 * 1024 * 1024);
    if (!txt || !txt.trim() || looksLikeHtmlPage(txt)) throw new Error('Google Doc khaali hai ya public nahi hai — Doc ko "Anyone with the link" (Viewer) share karo');
    return txt;
  }
  if (isDriveFolder(urlStr)) {
    // Folder link: andar brief wali file dhoondo (txt/md/Doc jaisi).
    const files = await listDriveFolder(urlStr).catch(() => []);
    const briefFile = files.find(f => /brief|requirement|readme|\.txt$|\.md$/i.test(f.name || ''));
    if (briefFile) return fetchDriveBriefText('https://drive.google.com/file/d/' + briefFile.id + '/view');
    throw new Error('Is Drive folder mein brief wali file (txt/md/Doc) nahi mili — brief file ka direct link do');
  }
  const fid = extractDriveId(urlStr);
  if (!fid) throw new Error('Is Drive link ko samajh nahi saka — file ya Doc ka link do');
  // Pehle uc export: .txt/.md file seedha text mein aati hai.
  const txt = await fetchTextUrl('https://drive.google.com/uc?export=download&id=' + fid, 6 * 1024 * 1024).catch(() => '');
  if (txt && txt.trim() && !looksLikeHtmlPage(txt) && !txt.includes('\0')) return txt;
  // Warna viewer page se preview text nikalo (Drive .txt preview dikhata hai).
  const html = await fetchTextUrl('https://drive.google.com/file/d/' + fid + '/view', 6 * 1024 * 1024);
  const plain = stripHtml(html);
  if (!plain || plain.length < 20) throw new Error('Is Drive file ko text mein nahi padha ja saka — Google Doc ya .txt file ka link do (file "Anyone with the link" share honi chahiye)');
  return plain;
}
// Dropbox file link se brief text nikalo (sirf single file; folder nahi).
async function fetchDropboxBriefText(urlStr) {
  if (isDropboxFolder(urlStr)) throw new Error('Ye Dropbox FOLDER link hai — brief wali single file (txt/md) ka link do');
  const direct = normalizeDropboxUrl(urlStr);
  if (!direct) throw new Error('Is Dropbox link ko samajh nahi saka — single file ka link do');
  const txt = await fetchTextUrl(direct, 6 * 1024 * 1024);
  if (!txt || !txt.trim()) throw new Error('Dropbox file khaali hai ya public nahi hai — file ko "Anyone with the link" share karo');
  if (looksLikeHtmlPage(txt)) {
    const plain = stripHtml(txt);
    if (!plain || plain.length < 20) throw new Error('Dropbox file ko text mein nahi padha ja saka — .txt/.md file ka link do');
    return plain;
  }
  return txt;
}
async function readBrief(briefUrl, briefText) {
  if (briefUrl) {
    const u = new URL(briefUrl);
    await assertPublicUrl(u);
    const m = u.pathname.match(/\/brief\/([A-Za-z0-9_-]{12,})/);
    if (/creatorbrief\.artistinfluence\.com$/i.test(u.hostname) && m) return fetchArtistInfluenceBrief(m[1]);
    // Google Doc / Drive file / Drive folder link se brief padho.
    if (extractGoogleDocId(briefUrl) || /drive\.google\.com\/file\/d\//i.test(briefUrl) || /drive\.google\.com\/uc\?/i.test(briefUrl) || isDriveFolder(briefUrl)) {
      return parseBriefText(await fetchDriveBriefText(briefUrl), briefUrl);
    }
    // Dropbox file link se brief padho.
    if (isDropboxUrl(briefUrl)) {
      return parseBriefText(await fetchDropboxBriefText(briefUrl), briefUrl);
    }
    // Seedhi .txt/.md/.csv file link — text seedha padho.
    if (/\.(txt|md|csv)$/i.test(u.pathname)) {
      return parseBriefText(await fetchTextUrl(briefUrl, 6 * 1024 * 1024), briefUrl);
    }
    const html = await fetchTextUrl(briefUrl);
    return parseBriefText(stripHtml(html), briefUrl);
  }
  if (briefText && briefText.trim()) return parseBriefText(briefText, '');
  throw new Error('Give a brief link or paste the brief text');
}
// List a PUBLIC Drive folder (embedded view), recursing into sub-folders (depth 2, cap 80 files).
async function listDriveFolder(folderUrl, depth = 0, seen = new Set()) {
  const idM = String(folderUrl).match(/folders\/([a-zA-Z0-9_-]{10,})/);
  if (!idM) throw new Error('That is not a Drive folder link');
  if (seen.has(idM[1])) return [];
  seen.add(idM[1]);
  const html = await fetchTextUrl('https://drive.google.com/embeddedfolderview?id=' + idM[1] + '#grid', 4 * 1024 * 1024);
  const entries = [];
  const re = /href="(https:\/\/drive\.google\.com\/(?:file\/d\/([a-zA-Z0-9_-]{10,})|drive\/folders\/([a-zA-Z0-9_-]{10,}))[^^"]*)"[^>]*>[\s\S]{0,1500}?flip-entry-title">([^<]+)/g;
  let mm;
  while ((mm = re.exec(html)) !== null) {
    if (mm[2]) entries.push({ kind: 'file', id: mm[2], name: mm[4].trim() });
    else if (mm[3] && depth < 2) entries.push({ kind: 'folder', id: mm[3], name: mm[4].trim() });
  }
  let files = entries.filter(e => e.kind === 'file').map(e => ({ id: e.id, name: e.name, folder: '', downloadUrl: '', openUrl: 'https://drive.google.com/file/d/' + e.id + '/view', durationSeconds: 0 }));
  for (const sub of entries.filter(e => e.kind === 'folder')) {
    if (files.length >= 80) break;
    try { const subFiles = await listDriveFolder('https://drive.google.com/drive/folders/' + sub.id, depth + 1, seen); for (const sf of subFiles) { sf.folder = sub.name + (sf.folder ? ' / ' + sf.folder : ''); files.push(sf); } } catch {}
  }
  return files.slice(0, 80);
}
function pickAudioFor(itemName, brief, platformPref) {
  const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ');
  const nameWords = new Set(norm(itemName).split(' ').filter(w => w.length > 2));
  let best = null, bestScore = -1;
  for (const a of (brief.audios || [])) {
    const tw = norm(a.title).split(' ').filter(w => w.length > 2);
    let score = tw.filter(w => nameWords.has(w)).length;
    if (platformPref && a.platform === platformPref) score += 0.5;
    if (score > bestScore) { bestScore = score; best = a; }
  }
  if (!best) return null;
  // Pair audios of the same song across platforms. Pasted briefs carry empty
  // titles, so empty-title audios pair together (single-song brief) instead
  // of collapsing `all` to [best] and hiding the other platform's audio.
  const pair = (brief.audios || []).filter(a => (a.title && best.title && a.title.toLowerCase() === best.title.toLowerCase()) || (!a.title && !best.title));
  return { primary: best, all: pair.length ? pair : [best] };
}
const CAMPAIGN_TEMPLATES = ['cinematic-ultra', 'glitch-rgb', 'velocity-ramp', 'spread-out-reveal'];
function buildPostingPack(brief, idx, itemName, duration, platformPref, editType) {
  const picked = pickAudioFor(itemName, brief, platformPref);
  const audio = picked ? picked.primary : null;
  const start = audio ? (Number(audio.startSeconds) || 0) : 0;
  const end = start + duration;
  const songName = (audio && audio.title) || brief.songTitle || brief.name || 'Original Sound';
  const titleParts = [];
  if (brief.artist) titleParts.push(brief.artist);
  if (songName) titleParts.push(songName);
  if (editType && editType.title) titleParts.push(editType.title);
  const title = (titleParts.join(' — ') || 'Campaign Edit') + ' | Video ' + (idx + 1);
  let captionBase = brief.captionText || brief.captionBase || '';
  if (!captionBase && brief.captionStarters && brief.captionStarters.length) captionBase = brief.captionStarters[idx % brief.captionStarters.length];
  if (!captionBase) captionBase = (brief.artist ? brief.artist + ' — ' : '') + songName;
  const captionBlock = [captionBase, (brief.hashtags || []).join(' '), (brief.tags || []).join(' ')].filter(x => x && x.trim()).join(' ').replace(/\s+/g, ' ').trim();
  return {
    title, captionBlock,
    music: audio ? { name: songName, platform: audio.platform, url: audio.url, startSeconds: start, endSeconds: end, timing: fmtTimeWords(start) + ' se lekar ' + fmtTimeWords(end) + ' tak (' + fmtTime(start) + ' – ' + fmtTime(end) + ')', all: picked.all } : { name: songName, platform: '', url: '', startSeconds: 0, endSeconds: duration, timing: fmtTimeWords(0) + ' se lekar ' + fmtTimeWords(duration) + ' tak (' + fmtTime(0) + ' – ' + fmtTime(duration) + ')', all: [] },
    onScreenText: songName,
  };
}
// Ek folder item download karo — ffprobe se PEHLE check karo ke file asal
// mein video hai (Drive kabhi kabhi video ki jagah sign-in/quota HTML page
// bhej deta hai — wahi "Downloaded item is not a video" ki asal wajah thi).
// Direct link fail ho to Drive confirm flow, phir yt-dlp — tab bhi na ho to
// saaf wajah ke saath fail karo, taake campaign us video ko skip karke aage badhe.
async function downloadFolderItem(item, idx) {
  const id = crypto.randomBytes(6).toString('hex');
  const dest = path.join(UPLOADS, 'camp-' + id + '.mp4');
  const name = item.name || ('video ' + (idx + 1));
  let lastProblem = null;
  // Sab se zyada kaam ki wajah (sign-in/quota/scan) — fallback chain ke aakhir
  // mein yt-dlp ki technical ghalti isay daba na de; aakhri error mein yahi likhni hai.
  let primaryProblem = null;
  const noteProblem = p => { if (p && /sign-in|quota|scan|web page/i.test(String(p)) && !primaryProblem) primaryProblem = String(p); };
  if (item.downloadUrl) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const info = await downloadHttp(item.downloadUrl, dest);
        const problem = downloadProblem(dest, info.contentType);
        if (!problem) {
          const meta = await probe(dest);
          if (meta.width) return dest;
          lastProblem = 'file download to ho gayi lekin us mein video stream nahi mila (corrupt ya audio-only file)';
        } else lastProblem = problem;
        noteProblem(lastProblem);
        break; // HTML page / corrupt file deterministic hai — dobara try bekaar hai
      } catch (e) {
        lastProblem = String(e.message || e);
        noteProblem(lastProblem);
        try { fs.unlinkSync(dest); } catch {}
        // Aarzi error (timeout / adhoora download) ho to ek baar dobara try karo.
        if (isTransientDownloadError(e) && attempt === 0) { await sleep(1500); continue; }
        break;
      }
    }
    try { fs.unlinkSync(dest); } catch {}
  }
  // Drive file ka openUrl — uc export + confirm form wala rasta (fetchSource).
  if (item.openUrl && /drive\.google\.com\/file\/d\//.test(item.openUrl)) {
    try { const rec = await fetchSource(item.openUrl); return rec.path; }
    catch (e) { lastProblem = String(e.message || e); noteProblem(lastProblem); }
  }
  // Aakhri koshish: yt-dlp Drive file links samajhta hai aur confirm flow khud karta hai.
  if (item.openUrl && /drive\.google\.com\/file\/d\//.test(item.openUrl)) {
    try {
      await detectYtdlpOnce();
      if (YTDLP_BIN) {
        const tmpl = path.join(UPLOADS, 'camp-' + id + '.%(ext)s');
        await runYtdlp(item.openUrl, tmpl);
        const found = fs.readdirSync(UPLOADS).find(f => f.startsWith('camp-' + id + '.'));
        if (found) {
          const p = path.join(UPLOADS, found);
          const problem = downloadProblem(p, '');
          const meta = problem ? null : await probe(p);
          if (meta && meta.width) return p;
          try { fs.unlinkSync(p); } catch {}
          lastProblem = problem || 'yt-dlp se file aayi lekin us mein video stream nahi mila';
        } else lastProblem = 'yt-dlp se koi file download nahi hui';
      }
    } catch (e) { lastProblem = String(e.message || e); }
  }
  throw new Error(downloadFailedMessage(name, primaryProblem || lastProblem));
}


// V5: MIX-UP — kai chhoti clips ko jod kar ek lambi video banana (min length ke liye)
async function mixSources(parts, tag) {
  const metas = [];
  for (const p of parts) metas.push(await probe(p));
  const inputs = []; const filters = []; const vLabels = []; const aLabels = [];
  let extra = parts.length;
  parts.forEach((p, j) => { inputs.push('-i', p); });
  parts.forEach((p, j) => {
    const d = Math.max(1, metas[j].duration || 1);
    filters.push(`[${j}:v]scale=720:1280:force_original_aspect_ratio=increase,crop=720:1280,fps=30,setsar=1,trim=duration=${d.toFixed(2)},setpts=PTS-STARTPTS[v${j}]`);
    vLabels.push(`[v${j}]`);
    if (metas[j].hasAudio) { filters.push(`[${j}:a]atrim=0:${d.toFixed(2)},asetpts=PTS-STARTPTS,aresample=48000[a${j}]`); }
    else { inputs.push('-f', 'lavfi', '-t', d.toFixed(2), '-i', 'anullsrc=channel_layout=stereo:sample_rate=48000'); filters.push(`[${extra}:a]asetpts=PTS-STARTPTS[a${j}]`); extra++; }
    aLabels.push(`[a${j}]`);
  });
  const inter = parts.map((_, j) => `[v${j}][a${j}]`).join('');
  const fc = filters.join(';') + ';' + inter + `concat=n=${parts.length}:v=1:a=1[v][a]`;
  const out = path.join(TMP, 'mix-' + tag + '.mp4');
  await run('ffmpeg', ['-y', ...inputs, '-filter_complex', fc, '-map', '[v]', '-map', '[a]', '-c:v', 'libx264', '-threads', '2', '-preset', 'veryfast', '-crf', '20', '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', out]);
  return out;
}
// V5: Dropbox source (file link -> direct download; folder link -> zip of the folder)
async function fetchDropbox(urlStr, campId) {
  const isFolder = /\/sh\/|\/scl\/fo\//.test(urlStr);
  if (!isFolder) {
    const direct = urlStr.replace(/([?&])dl=0/, '$1dl=1') + (urlStr.includes('dl=') ? '' : (urlStr.includes('?') ? '&dl=1' : '?dl=1'));
    const recId = crypto.randomBytes(6).toString('hex');
    const dest = path.join(UPLOADS, 'drop-' + recId + '.mp4');
    const info = await downloadHttp(direct, dest);
    const problem = downloadProblem(dest, info.contentType);
    if (problem) { try { fs.unlinkSync(dest); } catch {} throw new Error(downloadFailedMessage('Dropbox file', problem, 'Dropbox mein file ko "Anyone with the link" share karo ya doosri file try karo')); }
    const meta = await probe(dest);
    if (!meta.width) { try { fs.unlinkSync(dest); } catch {} throw new Error('That Dropbox link did not give a video file'); }
    return { items: [], singlePath: dest };
  }
  const zipUrl = urlStr.replace(/([?&])dl=[01]/, '$1dl=1') + (urlStr.includes('dl=') ? '' : (urlStr.includes('?') ? '&dl=1' : '?dl=1'));
  const dir = path.join(TMP, 'dropbox-' + campId); fs.mkdirSync(dir, { recursive: true });
  const zip = path.join(dir, 'folder.zip');
  await downloadHttp(zipUrl, zip);
  await run('unzip', ['-o', '-q', zip, '-d', path.join(dir, 'x')]);
  const found = [];
  const walk = d => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (VIDEO_EXTS.includes(path.extname(e.name).toLowerCase())) found.push(p); } };
  walk(path.join(dir, 'x'));
  found.sort();
  if (!found.length) throw new Error('No videos found in that Dropbox folder');
  return { items: found.map(p => ({ name: path.basename(p), folder: 'Dropbox', localPath: p, downloadUrl: '', openUrl: '', durationSeconds: 0 })), singlePath: null };
}
// V5: no-Drive campaigns — find content videos on YouTube by search (yt-dlp ytsearch)
function runYtdlpSearch(query, count, campId) {
  return new Promise(async (resolve, reject) => {
    if (!YTDLP_BIN) await detectYtdlpOnce();
    if (!YTDLP_BIN) return reject(new Error('yt-dlp is not installed (needed for video search)'));
    const tmpl = path.join(UPLOADS, 'search-' + campId + '-%(autoincrement)s.%(ext)s');
    const args = ['-f', 'bestvideo[height<=720][ext=mp4]+bestaudio[ext=m4a]/best[height<=720]/best', '--merge-output-format', 'mp4',
      '--socket-timeout', '30', '--retries', '2', '-o', tmpl, 'ytsearch' + count + ':' + query];
    const p = spawn(YTDLP_BIN, args); let err = '';
    const killer = setTimeout(() => { p.kill('SIGKILL'); reject(new Error('Video search timed out')); }, FETCH_TIMEOUT * 2);
    p.stderr.on('data', d => { err = (err + d.toString()).slice(-2000); });
    p.on('error', e => { clearTimeout(killer); reject(e); });
    p.on('close', code => { clearTimeout(killer); code === 0 ? resolve() : reject(new Error('Video search failed: ' + err.slice(-500))); });
  });
}
const audioCache = new Map();
async function downloadOfficialAudio(playbackUrl) {
  if (!playbackUrl) return null;
  if (audioCache.has(playbackUrl)) return audioCache.get(playbackUrl);
  const dest = path.join(TMP, 'audio-' + crypto.randomBytes(6).toString('hex') + '.mp3');
  await downloadHttp(playbackUrl, dest);
  const meta = await probe(dest);
  if (!meta.hasAudio) { try { fs.unlinkSync(dest); } catch {} return null; }
  audioCache.set(playbackUrl, dest);
  return dest;
}
async function runCampaign(camp) {
  camp.status = 'processing';
  try {
    const brief = camp.brief;
    const count = camp.count;
    // ---- collect source items ----
    let items = []; let singlePath = null;
    const driveUrl = camp.driveUrl || brief.driveUrl || '';
    if (camp.uploadPath) { singlePath = camp.uploadPath; }
    else if (/dropbox\.com/.test(camp.sourceUrl || driveUrl || '')) {
      const db = await fetchDropbox(camp.sourceUrl || driveUrl, camp.id);
      items = db.items; singlePath = db.singlePath;
    }
    else if (driveUrl && /drive\.google\.com\/drive\/folders\//.test(driveUrl)) {
      if (brief.folderItems && brief.folderItems.length && brief.driveUrl && driveUrl.split('?')[0] === brief.driveUrl.split('?')[0]) items = brief.folderItems.slice();
      if (!items.length) items = await listDriveFolder(driveUrl);
      if (!items.length) throw new Error('No videos found in that Drive folder — make sure it is shared as "Anyone with the link"');
    } else if (camp.sourceUrl) {
      const rec = await fetchSource(camp.sourceUrl); singlePath = rec.path;
    } else if (driveUrl) {
      const rec = await fetchSource(driveUrl); singlePath = rec.path;
    } else {
      // V5: brief-only campaign — required content type is searched + downloaded automatically
      const typeLabel = { 'movie': 'movie edit', 'tv': 'tv show edit', 'meme': 'meme', 'reaction': 'reaction video', 'music-video': 'music video', 'auto': 'edit' }[camp.contentType || 'auto'] || 'edit';
      const query = (camp.searchQuery || '').trim() || [brief.artist, brief.songTitle || brief.name, typeLabel].filter(Boolean).join(' ');
      camp.searchQueryUsed = query;
      await runYtdlpSearch(query, count, camp.id);
      const found = fs.readdirSync(UPLOADS).filter(f => f.startsWith('search-' + camp.id + '-')).sort();
      if (!found.length) throw new Error('No videos found for: ' + query);
      items = found.map(f => ({ name: f, folder: 'YouTube search: ' + query, localPath: path.join(UPLOADS, f), downloadUrl: '', openUrl: '', durationSeconds: 0 }));
    }
    camp.sourceCount = items.length || 1;
    // Kharab source ko skip karke folder ki agli video use karne ke liye:
    // preferred = har video ki pehli pasand; failed = download na hone wali.
    const usedPref = new Set();
    for (let k = 0; k < count; k++) if (items.length) usedPref.add(k % items.length);
    const failedIdx = new Set();
    let altCursor = 0;
    const nextAlternate = () => {
      for (let a = 0; a < items.length; a++) { const c = altCursor % items.length; altCursor++; if (!failedIdx.has(c) && !usedPref.has(c)) return c; }
      for (let a = 0; a < items.length; a++) { const c = altCursor % items.length; altCursor++; if (!failedIdx.has(c)) return c; }
      return -1;
    };
    const editType = (brief.editTypes && brief.editTypes[camp.editTypeIndex]) || (brief.editTypes && brief.editTypes[0]) || null;
    const duration = camp.duration || brief.durationSeconds || 20;
    const cut = brief.cutSeconds || 3;
    for (let i = 0; i < count; i++) {
      if (camp.deleted) return;
      const item = items.length ? items[i % items.length] : null;
      const pack = buildPostingPack(brief, i, item ? item.name : (camp.sourceName || 'video'), duration, camp.platform, editType);
      const recItem = { index: i, status: 'processing', sourceName: item ? (item.folder ? item.folder + ' / ' : '') + item.name : (camp.sourceName || 'uploaded/linked video'), title: pack.title, captionBlock: pack.captionBlock, music: pack.music, output: null, error: null, durationSeconds: 0, skippedSources: [] };
      camp.items.push(recItem);
      try {
        const minD = camp.minDuration || 15, maxD = Math.max(minD, camp.maxDuration || duration || 20);
        let inputPath = singlePath;
        let useItem = item;
        if (item && item.localPath) inputPath = item.localPath;
        else if (item) {
          // Preferred source download na ho (Drive sign-in/quota HTML page
          // waghera) to folder ki agli unused video try karo — ek kharab file
          // ki wajah se poori video fail nahi honi chahiye ("koi bhi video le
          // ke edit kar ke de"). 6 koshishon ke baad hi video ko failed likho.
          let lastErr = null;
          for (let attempt = 0; attempt < 6 && useItem; attempt++) {
            try { inputPath = await downloadFolderItem(useItem, i); lastErr = null; break; }
            catch (e) {
              lastErr = e;
              const curIdx = items.indexOf(useItem);
              if (curIdx >= 0) failedIdx.add(curIdx);
              recItem.skippedSources.push((useItem.name || 'video') + ': ' + String(e.message || e).slice(0, 200));
              const alt = nextAlternate();
              if (alt < 0) break;
              useItem = items[alt];
            }
          }
          if (!inputPath || lastErr) throw lastErr || new Error('Source download nahi hui');
          if (useItem !== item) recItem.sourceName = (useItem.folder ? useItem.folder + ' / ' : '') + useItem.name + ' (pehli file download nahi hui to ye wali use ki)';
        }
        let srcDur = useItem && useItem.durationSeconds ? useItem.durationSeconds : 0;
        if (!srcDur && inputPath) srcDur = (await probe(inputPath)).duration || 0;
        const variant = items.length ? 0 : i; // single source -> variants by start offset + template rotation
        let startOffset = (camp.startSecond || 0) + variant * Math.min(8, Math.max(0, duration / 2));
        let D = Math.min(maxD, Math.max(minD, (srcDur - startOffset) || maxD));
        if (srcDur && (srcDur - startOffset) < minD) {
          // Source chhota hai — MIX-UP: agli clips jod kar min length puri karo
          const seq = [];
          if (items.length) { for (let k = 0; k < items.length; k++) seq.push(items[(i + k) % items.length]); }
          const partPaths = [inputPath]; const partNames = [useItem ? useItem.name : (item ? item.name : 'video')]; let total = srcDur;
          let sIdx = 1;
          while (total < minD && partPaths.length < 5) {
            if (items.length) {
              if (sIdx >= seq.length && items.length === 1) { partPaths.push(inputPath); partNames.push(partNames[0] + ' (repeat)'); total += srcDur; }
              else if (sIdx < seq.length) {
                const nx = seq[sIdx++];
                try {
                  const np = nx.localPath || await downloadFolderItem(nx, i);
                  const nd = nx.durationSeconds || (await probe(np)).duration || 0;
                  if (nd > 0) { partPaths.push(np); partNames.push(nx.name); total += nd; }
                } catch (e) {
                  // Mix ka ek part download na ho to us part ko chhodo, video ko fail mat karo.
                  const fIdx = items.indexOf(nx); if (fIdx >= 0) failedIdx.add(fIdx);
                  recItem.skippedSources.push(nx.name + ': ' + String(e.message || e).slice(0, 200));
                }
              }
              else break;
            } else { partPaths.push(inputPath); partNames.push(partNames[0] + ' (repeat)'); total += srcDur; }
          }
          if (partPaths.length > 1) {
            inputPath = await mixSources(partPaths, camp.id + '-' + i);
            startOffset = 0;
            D = Math.min(maxD, Math.max(minD, total));
            recItem.mixedFrom = partNames;
            recItem.sourceName = 'Mix: ' + partNames.join(' + ');
          }
        }
        const pack2 = buildPostingPack(brief, i, (useItem || item) ? (useItem || item).name : (camp.sourceName || 'video'), D, camp.platform, editType);
        recItem.title = pack2.title; recItem.captionBlock = pack2.captionBlock; recItem.music = pack2.music; recItem.durationSeconds = D;
        const tpl = camp.template || CAMPAIGN_TEMPLATES[i % CAMPAIGN_TEMPLATES.length];
        const prompt = `hook in first 2 seconds, hard cut at ${cut} seconds, 3d cut, sharpen, big title "${pack.onScreenText.replace(/"/g, '')}", sound effects whoosh bass hit, captions`;
        // V5: apply the brief's official audio over the video (its own start time)
        let replaceAudioPath = null, replaceAudioStart = 0;
        const pickedA = pickAudioFor((useItem || item) ? (useItem || item).name : (camp.sourceName || ''), brief, camp.platform);
        if (pickedA && pickedA.primary && pickedA.primary.playbackUrl) {
          try { replaceAudioPath = await downloadOfficialAudio(pickedA.primary.playbackUrl); replaceAudioStart = Number(pickedA.primary.startSeconds) || 0; } catch (e) { recItem.audioNote = 'Official audio download failed — source audio kept'; }
        }
        if (replaceAudioPath) recItem.audioApplied = true; else if (!recItem.audioNote) recItem.audioNote = 'Is brief ke audio ka playable file nahi mila — video ki apni audio rakhi gayi hai (posting par official audio link se lagana hoga)';
        const plan = parsePrompt(prompt, null, { template: tpl, captionMode: 'custom', captionText: pack2.onScreenText, captionColor: 'multi', captionStyle: 'outline', captionSize: 'large', captionPos: 'bottom' });
        plan.title = null; // title ab multi-color animated PNG se ayega (neeche overlay)
        plan.steps.push('Multi-color animated title (har word alag color) + multi-color animated captions');
        const jobId = crypto.randomBytes(6).toString('hex');
        const job = { id: jobId, status: 'queued', plan, prompt, preset: null, template: plan.template, sourceType: 'campaign', duration: D, format: '9:16', createdAt: new Date().toISOString(), output: null, error: null, startOffset, bitrateCap: '8M', replaceAudioPath, replaceAudioStart, multiColorTitle: pack2.onScreenText };
        jobs.set(jobId, job);
        await runJobLocked(job, inputPath);
        if (job.status !== 'done') throw new Error(job.error || 'render failed');
        recItem.status = 'done'; recItem.output = job.output; recItem.outputSize = job.outputSize; recItem.jobId = jobId; recItem.planSteps = plan.steps;
      } catch (e) { recItem.status = 'error'; recItem.error = String(e.message || e).slice(0, 600); }
    }
    if (camp.deleted) return;
    // Ready ONLY when EVERY video finished with an output — never on partial
    // success. Save se lekar yahan tak campaign "processing" hi rehta hai.
    const doneN = camp.items.filter(x => x.status === 'done' && x.output).length;
    if (doneN === camp.items.length && camp.items.length > 0) camp.status = 'done';
    else if (doneN === 0) { camp.status = 'error'; camp.error = 'All videos failed — see each item for its error'; }
    else { camp.status = 'partial'; camp.error = doneN + '/' + camp.items.length + ' videos ready — ' + (camp.items.length - doneN) + ' failed, see each item for its error'; }
  } catch (e) { camp.status = 'error'; camp.error = String(e.message || e).slice(0, 800); }
}

// ---------------- HTTP ----------------
function json(res, code, obj) { const b = JSON.stringify(obj); res.writeHead(code, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(b) }); res.end(b); }
const boolField = v => v === undefined ? undefined : (v === 'true' || v === '1' || v === 'on' || v === true);
function optsFromFields(f) {
  return {
    curve: f.curve || undefined, autoCurves: boolField(f.autoCurves), sfx: boolField(f.sfx), threeDCut: boolField(f.threeDCut),
    template: f.template || undefined, fx3d: boolField(f.fx3d), glitch: boolField(f.glitch), grain: boolField(f.grain),
    vignette: boolField(f.vignette), flash: boolField(f.flash), shake: boolField(f.shake),
    motion: f.motion || undefined, speed: f.speed || undefined,
    sfxWhoosh: boolField(f.sfxWhoosh), sfxHit: boolField(f.sfxHit), sfxRiser: boolField(f.sfxRiser),
    captionMode: f.captionMode || undefined, captionText: f.captionText || undefined,
    captionFont: f.captionFont || undefined, captionColor: f.captionColor || undefined,
    captionStyle: f.captionStyle || undefined, captionSize: f.captionSize || undefined,
    captionPos: f.captionPos || undefined,
  };
}
function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let b = ''; req.on('data', c => { b += c; if (b.length > 1024 * 1024) { reject(new Error('Body too large')); req.destroy(); } });
    req.on('end', () => { try { resolve(JSON.parse(b || '{}')); } catch { reject(new Error('Bad JSON')); } });
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (url.pathname === '/' || url.pathname === '/index.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); return res.end(fs.readFileSync(path.join(ROOT, 'index.html')));
    }
    if (url.pathname === '/api/health') { if (!YTDLP_OK) detectYtdlpOnce(); return json(res, 200, { ok: true, app: 'A4 Auto Editor', version: VERSION, ffmpeg: FFMPEG_OK, ytdlp: YTDLP_OK, whisper: !!process.env.OPENAI_API_KEY, font: FONT ? path.basename(FONT) : 'default', fonts: Object.keys(FONT_FILES), sources: ['upload', 'youtube', 'drive', 'direct'], campaign: true, briefReader: true, driveFolder: true, presets: Object.keys(PRESETS), templates: TEMPLATES.length, effects: EFFECTS }); }
    if (url.pathname === '/api/source-info' && req.method === 'GET') {
      const raw = url.searchParams.get('url') || '';
      const type = detectSourceType(raw);
      return json(res, 200, { url: raw, type, driveId: type === 'drive' ? extractDriveId(raw) : null, isFolder: isDriveFolder(raw), ytdlp: YTDLP_OK });
    }
    if (url.pathname === '/api/fetch' && req.method === 'POST') {
      const j = await readJsonBody(req);
      if (!j.url) return json(res, 400, { error: 'Missing "url" in JSON body' });
      try {
        const rec = await fetchSource(j.url);
        return json(res, 200, { sourceId: rec.id, filename: rec.filename, originalName: rec.originalName, type: rec.type, size: fs.statSync(rec.path).size, meta: rec.meta });
      } catch (e) { return json(res, 400, { error: String(e.message || e) }); }
    }
    if (url.pathname === '/api/templates' && req.method === 'GET') {
      return json(res, 200, { templates: TEMPLATES.map(t => ({ id: t.id, name: t.name, icon: t.icon, description: t.description, preset: t.preset, settings: t.settings })) });
    }
    if (url.pathname === '/api/plan' && req.method === 'POST') {
      let b = ''; req.on('data', c => b += c); req.on('end', () => { try { const j = JSON.parse(b || '{}');
        return json(res, 200, { plan: parsePrompt(j.prompt, j.preset, optsFromFields(j)) }); }
        catch { return json(res, 400, { error: 'Bad JSON' }); } });
      return;
    }
    if (url.pathname === '/api/edit' && req.method === 'POST') {
      let fields = {}, file = null;
      const ct = req.headers['content-type'] || '';
      if (ct.includes('application/json')) { fields = await readJsonBody(req); }
      else { const mp = await parseMultipart(req); fields = mp.fields; file = mp.file; }
      const id = crypto.randomBytes(6).toString('hex');
      let inputPath = null, sourceType = 'upload';
      if (file) {
        const ext = (path.extname(file.filename) || '.mp4').toLowerCase();
        if (!VIDEO_EXTS.includes(ext)) return json(res, 400, { error: 'Only mp4/mov/mkv/webm allowed' });
        inputPath = path.join(UPLOADS, id + ext);
        fs.writeFileSync(inputPath, file.data);
      } else if (fields.sourceId) {
        const rec = sources.get(String(fields.sourceId));
        if (!rec || !fs.existsSync(rec.path)) return json(res, 400, { error: 'Unknown or expired sourceId — fetch the link again' });
        inputPath = rec.path; sourceType = rec.type;
      } else if (fields.sourceUrl) {
        try { const rec = await fetchSource(fields.sourceUrl); inputPath = rec.path; sourceType = rec.type; }
        catch (e) { return json(res, 400, { error: String(e.message || e) }); }
      } else {
        return json(res, 400, { error: 'No video: upload a file (field "video"), or send "sourceId" (from /api/fetch) or "sourceUrl"' });
      }
      const plan = parsePrompt(fields.prompt, fields.preset, optsFromFields(fields));
      const job = { id, status: 'queued', plan, prompt: fields.prompt || '', preset: fields.preset || null, template: plan.template, sourceType,
        duration: Math.min(120, Math.max(3, parseFloat(fields.duration) || 20)),
        format: FORMATS[fields.format] ? fields.format : '9:16', createdAt: new Date().toISOString(), output: null, error: null };
      jobs.set(id, job); runJobLocked(job, inputPath);
      return json(res, 202, { jobId: id, status: job.status, plan });
    }
    // ---------------- V4 Campaign Mode routes ----------------
    if (url.pathname === '/api/brief' && req.method === 'POST') {
      const j = await readJsonBody(req);
      try {
        const brief = await readBrief(j.url || '', j.text || '');
        const id = crypto.randomBytes(6).toString('hex');
        briefs.set(id, brief);
        return json(res, 200, { briefId: id, brief: { ...brief, rawText: undefined, folderItems: brief.folderItems ? brief.folderItems.slice(0, 80) : [] } });
      } catch (e) { return json(res, 400, { error: String(e.message || e) }); }
    }
    if (url.pathname === '/api/campaign' && req.method === 'POST') {
      let fields = {}, file = null;
      const cct = req.headers['content-type'] || '';
      if (cct.includes('application/json')) { fields = await readJsonBody(req); }
      else { const mp = await parseMultipart(req); fields = mp.fields; file = mp.file; }
      try {
        let brief = null;
        if (fields.briefId && briefs.get(String(fields.briefId))) brief = briefs.get(String(fields.briefId));
        else brief = await readBrief(fields.briefUrl || '', fields.briefText || '');
        const campId = crypto.randomBytes(6).toString('hex');
        let uploadPath = null, sourceName = '';
        if (file) {
          const ext = (path.extname(file.filename) || '.mp4').toLowerCase();
          if (!VIDEO_EXTS.includes(ext)) return json(res, 400, { error: 'Only mp4/mov/mkv/webm allowed' });
          uploadPath = path.join(UPLOADS, 'campup-' + campId + ext);
          fs.writeFileSync(uploadPath, file.data); sourceName = file.filename;
        }
        const camp = { id: campId, status: 'queued', brief, items: [], error: null, createdAt: new Date().toISOString(),
          count: Math.min(10, Math.max(1, parseInt(fields.count) || 3)),
          duration: Math.min(60, Math.max(5, parseFloat(fields.duration) || brief.durationSeconds || 20)),
          driveUrl: fields.driveUrl || '', sourceUrl: fields.sourceUrl || '', uploadPath, sourceName,
          platform: fields.platform || 'Instagram', editTypeIndex: Math.max(0, parseInt(fields.editTypeIndex) || 0),
          startSecond: Math.max(0, parseFloat(fields.startSecond) || 0), contentType: fields.contentType || 'auto', searchQuery: fields.searchQuery || '',
          minDuration: Math.min(60, Math.max(5, parseFloat(fields.minDuration) || 15)), maxDuration: Math.min(90, Math.max(5, parseFloat(fields.maxDuration) || parseFloat(fields.duration) || 20)),
          template: fields.template || '', name: String(fields.name || fields.campaignName || '').slice(0, 120) };
        campaignJobs.set(campId, camp);
        runCampaign(camp);
        return json(res, 202, { campaignId: campId, status: camp.status, briefName: brief.name, count: camp.count });
      } catch (e) { return json(res, 400, { error: String(e.message || e) }); }
    }
    const dm = url.pathname.match(/^\/api\/campaigns\/([a-f0-9]+)$/);
    if (dm && req.method === 'DELETE') {
      const camp = campaignJobs.get(dm[1]);
      if (!camp) return json(res, 404, { error: 'Campaign not found' });
      camp.deleted = true; // in-flight render loop stops after the current item
      campaignJobs.delete(dm[1]);
      // Best-effort: delete rendered outputs + the uploaded source file.
      try { for (const it of (camp.items || [])) { if (it.output) { const f = path.join(OUTPUTS, path.basename(it.output)); if (fs.existsSync(f)) fs.unlinkSync(f); } } } catch (e) {}
      try { if (camp.uploadPath && fs.existsSync(camp.uploadPath)) fs.unlinkSync(camp.uploadPath); } catch (e) {}
      return json(res, 200, { ok: true });
    }
    const cm = url.pathname.match(/^\/api\/campaigns\/([a-f0-9]+)$/);
    if (cm) { const camp = campaignJobs.get(cm[1]); if (!camp) return json(res, 404, { error: 'Campaign not found' }); return json(res, 200, { id: camp.id, status: camp.status, error: camp.error, count: camp.count, name: camp.name || '', sourceCount: camp.sourceCount || null, brief: { name: camp.brief.name, artist: camp.brief.artist, songTitle: camp.brief.songTitle, hashtags: camp.brief.hashtags, endDate: camp.brief.endDate, audios: camp.brief.audios || [] }, audios: camp.brief.audios || [], driveUrl: camp.driveUrl || '', sourceUrl: camp.sourceUrl || '', startSecond: camp.startSecond || 0, minDuration: camp.minDuration, maxDuration: camp.maxDuration, platform: camp.platform, contentType: camp.contentType, searchQuery: camp.searchQuery || '', template: camp.template || '', editTypeIndex: camp.editTypeIndex || 0, editTypes: (camp.brief.editTypes || []).map(e => e.title || ''), artist: camp.brief.artist || '', songTitle: camp.brief.songTitle || '', items: camp.items }); }

    const jm = url.pathname.match(/^\/api\/jobs\/([a-f0-9]+)$/);
    if (jm) { const job = jobs.get(jm[1]); if (!job) return json(res, 404, { error: 'Job not found' }); return json(res, 200, job); }
    if (url.pathname.startsWith('/outputs/')) {
      const fp = path.join(OUTPUTS, path.basename(url.pathname));
      if (!fs.existsSync(fp)) return json(res, 404, { error: 'Not found' });
      res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Disposition': `attachment; filename="${path.basename(fp)}"`, 'Content-Length': fs.statSync(fp).size });
      return fs.createReadStream(fp).pipe(res);
    }
    return json(res, 404, { error: 'Not found' });
  } catch (e) { return json(res, 500, { error: String(e.message || e) }); }
});
server.listen(PORT, () => console.log(`A4 Auto Editor v${VERSION} listening on ${PORT} (ffmpeg=${FFMPEG_OK}, font=${FONT})`));
