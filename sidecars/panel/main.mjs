#!/usr/bin/env node
/**
 * Antigravity Lite Enhancer
 * Zero-dependency, non-invasive plugin combining:
 *   1. Inline per-turn summary line below each reply (model, In/Out tokens, cache hit rate)
 *   2. Custom background image with clean frosted surfaces & zero visual clutter
 *
 * Strictly read-only on transcript.jsonl (0 token/quota cost) and never modifies app.asar.
 * Automatically discovers Antigravity's DevToolsActivePort (macOS / Linux / Windows).
 *
 * Flags:
 *   --dump   Print parsed turn summaries for the latest conversation and exit.
 *   --once   Run one CDP sync pass and exit.
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import crypto from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const HTML_PATH = join(__dirname, 'index.html');

const GEMINI_DIR = path.join(os.homedir(), '.gemini');
const CONFIG_DIR = path.join(GEMINI_DIR, 'config', 'lite-enhancer');
const CONFIG_PATH = path.join(CONFIG_DIR, 'config.json');
const BRAIN_DIR =
  process.env.AGY_BRAIN_DIR || path.join(GEMINI_DIR, 'antigravity', 'brain');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const POLL_MS = Number(process.env.AGY_POLL_MS || 1200);
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024; // 25 MB

const ALLOWED_EXTS = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
};

const MIME_TO_EXT = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/avif': '.avif',
  'image/bmp': '.bmp',
};

const DEFAULT_CONFIG = {
  // Feature 1: Turn summary line
  turnSummaryEnabled: true,

  // Feature 2: Custom background
  bgEnabled: false,
  sakuraGlassEnabled: true, // Optional frosted-glass UI chrome when Tama Sakura theme is active
  imageFile: '', // filename stored inside CONFIG_DIR
  opacity: 0.35, // 0..1 wallpaper strength (auto-linked readability veil = 1 - opacity)
  surfaceOpacity: 0.72, // 0.15..1 frosted card / sidebar opacity
  blur: 0, // 0..24 px
  fit: 'cover', // cover | contain | auto
  position: 'center', // center | top | bottom | left | right
  scope: 'all', // all | chat
  updatedAt: 0,
};

const args = new Set(process.argv.slice(2));
const DUMP_MODE = args.has('--dump');
const ONCE_MODE = args.has('--once');

fs.mkdirSync(CONFIG_DIR, { recursive: true });

function clamp(n, min, max, fallback) {
  const v = Number(n);
  if (!Number.isFinite(v)) return fallback;
  return Math.min(max, Math.max(min, v));
}

function sanitizeConfig(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const fit = ['cover', 'contain', 'auto'].includes(src.fit) ? src.fit : DEFAULT_CONFIG.fit;
  const position = ['center', 'top', 'bottom', 'left', 'right'].includes(src.position)
    ? src.position
    : DEFAULT_CONFIG.position;
  const scope = ['all', 'chat'].includes(src.scope) ? src.scope : DEFAULT_CONFIG.scope;
  const imageFile =
    typeof src.imageFile === 'string' && path.basename(src.imageFile) === src.imageFile
      ? src.imageFile
      : '';
  return {
    turnSummaryEnabled: src.turnSummaryEnabled !== false,
    bgEnabled: Boolean(src.bgEnabled ?? src.enabled ?? false),
    sakuraGlassEnabled: src.sakuraGlassEnabled !== false,
    imageFile,
    opacity: clamp(src.opacity, 0, 1, DEFAULT_CONFIG.opacity),
    surfaceOpacity: clamp(src.surfaceOpacity, 0.15, 1, DEFAULT_CONFIG.surfaceOpacity),
    blur: Math.round(clamp(src.blur, 0, 24, DEFAULT_CONFIG.blur)),
    fit,
    position,
    scope,
    updatedAt: Number(src.updatedAt) || Date.now(),
  };
}

function migrateLegacyConfigIfNeeded() {
  if (fs.existsSync(CONFIG_PATH)) return;
  const legacyDir = path.join(GEMINI_DIR, 'config', 'custom-bg');
  const legacyConfigPath = path.join(legacyDir, 'config.json');
  if (!fs.existsSync(legacyConfigPath)) return;
  try {
    const legacy = JSON.parse(fs.readFileSync(legacyConfigPath, 'utf8'));
    const next = sanitizeConfig({ ...legacy, bgEnabled: Boolean(legacy.enabled) });
    if (legacy.imageFile && path.basename(legacy.imageFile) === legacy.imageFile) {
      const srcImg = path.join(legacyDir, legacy.imageFile);
      if (fs.existsSync(srcImg)) {
        fs.copyFileSync(srcImg, path.join(CONFIG_DIR, legacy.imageFile));
      } else {
        next.imageFile = '';
      }
    }
    fs.writeFileSync(CONFIG_PATH, JSON.stringify(next, null, 2));
  } catch {
    // ignore migration failure
  }
}

migrateLegacyConfigIfNeeded();

let config = (() => {
  try {
    return sanitizeConfig(JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')));
  } catch {
    return { ...DEFAULT_CONFIG };
  }
})();

function saveConfig(patch) {
  config = sanitizeConfig({ ...config, ...patch, updatedAt: Date.now() });
  fs.mkdirSync(CONFIG_DIR, { recursive: true });
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2));
  broadcastSoon();
  return config;
}

function getImagePath() {
  if (!config.imageFile) return null;
  const full = path.join(CONFIG_DIR, path.basename(config.imageFile));
  if (!full.startsWith(CONFIG_DIR + path.sep)) return null;
  return fs.existsSync(full) ? full : null;
}

function getMime(filePath) {
  const ext = path.extname(filePath || '').toLowerCase();
  return ALLOWED_EXTS[ext] || 'application/octet-stream';
}

function removeOldWallpapers(keepFile) {
  try {
    for (const f of fs.readdirSync(CONFIG_DIR)) {
      if (f.startsWith('wallpaper.') && f !== keepFile) {
        fs.rmSync(path.join(CONFIG_DIR, f), { force: true });
      }
    }
  } catch {
    // ignore
  }
}

// ---------------------------------------------------------------------------
// Private loopback wallpaper server (serves only the single active image)
// ---------------------------------------------------------------------------

const IMAGE_TOKEN = crypto.randomBytes(12).toString('hex');
let imageServerPort = 0;

function startImageServer() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
      if (req.method !== 'GET' || reqUrl.pathname !== `/${IMAGE_TOKEN}/bg`) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      const imgPath = getImagePath();
      if (!imgPath) {
        res.writeHead(404);
        res.end('No wallpaper');
        return;
      }
      try {
        const buf = fs.readFileSync(imgPath);
        res.writeHead(200, {
          'Content-Type': getMime(imgPath),
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
          'Access-Control-Allow-Origin': '*',
        });
        res.end(buf);
      } catch {
        res.writeHead(500);
        res.end('Read error');
      }
    });
    srv.listen(0, '127.0.0.1', () => {
      imageServerPort = srv.address().port;
      resolve(srv);
    });
  });
}

// ---------------------------------------------------------------------------
// Transcript parser (Turn Summary)
// ---------------------------------------------------------------------------

function fmtK(n) {
  const v = Number(n) || 0;
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(2).replace(/\.?0+$/, '')}M`;
  if (v >= 1_000) return `${(v / 1_000).toFixed(1)}K`;
  return String(Math.round(v));
}

function fmtModel(raw) {
  if (!raw) return 'Model';
  const cleaned = String(raw)
    .trim()
    .replace(/-(low|medium|high|xhigh|minimal|thinking|preview)$/i, '')
    .replace(/[_-]+/g, ' ');
  return cleaned.replace(/\b[a-z]/g, (ch) => ch.toUpperCase());
}

function fmtTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (x) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function buildTurnPayload(turn) {
  const modelName = fmtModel(turn.model);
  const sumHit = turn.sumIn > 0 ? Math.round((turn.sumCache / turn.sumIn) * 100) : 0;
  const lastHit = turn.lastIn > 0 ? Math.round((turn.lastCache / turn.lastIn) * 100) : 0;

  const turnText = `本轮汇总 · ${modelName} · In ${fmtK(turn.sumIn)} · Out ${fmtK(turn.sumOut)} · 缓存 ${sumHit}%`;
  const lastText = `本次请求 · ${modelName} · In ${fmtK(turn.lastIn)} · Out ${fmtK(turn.lastOut)} · 缓存 ${lastHit}%`;

  const lines = [
    `本轮汇总 · ${turn.calls} 次请求 · 模型: ${modelName}`,
    turn.lastAt ? `时间: ${fmtTime(turn.lastAt)}` : null,
    `未缓存输入: ${turn.sumNew.toLocaleString()} · 缓存读取: ${turn.sumCache.toLocaleString()} · 总输入: ${turn.sumIn.toLocaleString()} · 命中 ${sumHit}%`,
    `输出: ${turn.sumOut.toLocaleString()} tokens`,
  ];
  if (turn.calls > 1) {
    lines.push(
      `末次请求: 未缓存 ${turn.lastNew.toLocaleString()} · 缓存 ${turn.lastCache.toLocaleString()} · 总输入 ${turn.lastIn.toLocaleString()} · 命中 ${lastHit}% · 输出 ${turn.lastOut.toLocaleString()}`,
      `点击在「本轮汇总」与「本次请求」之间切换`,
    );
  }

  return { turnText, lastText, title: lines.filter(Boolean).join('\n'), multi: turn.calls > 1 };
}

function parseTranscript(filePath) {
  let raw = '';
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch {
    return [];
  }

  const turns = [];
  let cur = null;
  const ensure = () => {
    if (!cur) {
      cur = {
        calls: 0,
        sumNew: 0,
        sumCache: 0,
        sumIn: 0,
        sumOut: 0,
        lastNew: 0,
        lastCache: 0,
        lastIn: 0,
        lastOut: 0,
        model: '',
        lastAt: '',
      };
    }
  };

  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    let e;
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }
    if (e.type === 'USER_INPUT') {
      if (cur && cur.calls > 0) turns.push(cur);
      cur = null;
      ensure();
      continue;
    }
    if (e.type === 'PLANNER_RESPONSE') {
      ensure();
      const newIn = Number(e.input_tokens) || 0;
      const cacheRead = Number(e.cache_read_tokens) || 0;
      const totalIn = newIn + cacheRead;
      const outTok = Number(e.output_tokens) || 0;

      cur.calls += 1;
      cur.sumNew += newIn;
      cur.sumCache += cacheRead;
      cur.sumIn += totalIn;
      cur.sumOut += outTok;
      cur.lastNew = newIn;
      cur.lastCache = cacheRead;
      cur.lastIn = totalIn;
      cur.lastOut = outTok;
      if (e.model) cur.model = e.model;
      if (e.created_at) cur.lastAt = e.created_at;
    }
  }
  if (cur && cur.calls > 0) turns.push(cur);
  return turns.map(buildTurnPayload);
}

const transcriptCache = new Map();

function scanTranscripts() {
  if (!config.turnSummaryEnabled && !DUMP_MODE) {
    return { conversations: {}, latestId: null, sig: 'off' };
  }
  let entries = [];
  try {
    entries = fs.readdirSync(BRAIN_DIR, { withFileTypes: true });
  } catch {
    return { conversations: {}, latestId: null, sig: '' };
  }

  const found = [];
  for (const ent of entries) {
    if (!ent.isDirectory() || !UUID_RE.test(ent.name)) continue;
    const logPath = path.join(BRAIN_DIR, ent.name, '.system_generated', 'logs', 'transcript.jsonl');
    try {
      const st = fs.statSync(logPath);
      found.push({ id: ent.name.toLowerCase(), logPath, mtimeMs: st.mtimeMs, size: st.size });
    } catch {
      // no transcript yet
    }
  }

  found.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const top = found.slice(0, 25);

  const conversations = {};
  const sigParts = [];

  for (const item of top) {
    const prev = transcriptCache.get(item.id);
    if (!prev || prev.mtimeMs !== item.mtimeMs || prev.size !== item.size) {
      transcriptCache.set(item.id, {
        mtimeMs: item.mtimeMs,
        size: item.size,
        turns: parseTranscript(item.logPath),
      });
    }
    conversations[item.id] = transcriptCache.get(item.id).turns;
    sigParts.push(`${item.id}:${item.mtimeMs}:${item.size}`);
  }

  return {
    conversations,
    latestId: top[0]?.id || null,
    sig: sigParts.join('|'),
  };
}

// ---------------------------------------------------------------------------
// DevToolsActivePort discovery & minimal CDP client (Node 22 built-in WS)
// ---------------------------------------------------------------------------

function getDevToolsPortFiles() {
  const home = os.homedir();
  const list = [
    path.join(home, 'Library', 'Application Support', 'Antigravity', 'DevToolsActivePort'),
    path.join(home, '.config', 'Antigravity', 'DevToolsActivePort'),
  ];
  if (process.env.APPDATA) {
    list.push(path.join(process.env.APPDATA, 'Antigravity', 'DevToolsActivePort'));
  }
  return list;
}

function readActiveCdpPort() {
  if (process.env.AGY_CDP_PORT) {
    const p = Number(process.env.AGY_CDP_PORT);
    if (Number.isInteger(p) && p > 0) return p;
  }
  for (const file of getDevToolsPortFiles()) {
    try {
      const line = fs.readFileSync(file, 'utf8').trim().split(/\r?\n/)[0];
      const p = Number(line);
      if (Number.isInteger(p) && p > 0) return p;
    } catch {
      // ignore missing file
    }
  }
  return null;
}

function buildInjectExpr(turnData) {
  const imgPath = getImagePath();
  const bgActive = Boolean(config.bgEnabled && imgPath && imageServerPort > 0);
  const imageUrl = bgActive
    ? `http://127.0.0.1:${imageServerPort}/${IMAGE_TOKEN}/bg?v=${config.updatedAt}`
    : '';

  const payload = {
    summary: {
      enabled: config.turnSummaryEnabled,
      conversations: turnData.conversations,
      latestId: turnData.latestId,
    },
    sakuraGlass: Boolean(config.sakuraGlassEnabled),
    bg: {
      active: bgActive,
      imageUrl,
      opacity: config.opacity,
      surfaceOpacity: config.surfaceOpacity,
      blur: config.blur,
      fit: config.fit,
      position: config.position,
      scope: config.scope,
    },
  };

  return `(() => {
    const P = ${JSON.stringify(payload)};
    const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

    // =================== 1. Turn Summary ===================
    const TS_STYLE_ID = 'agy-lite-ts-style';
    const TS_CLS = 'agy-lite-turn-summary';

    function removeTurnSummary() {
      document.getElementById(TS_STYLE_ID)?.remove();
      document.querySelectorAll('.' + TS_CLS).forEach((el) => el.remove());
      if (window.__AGY_LITE_TS_OBS__) {
        try { window.__AGY_LITE_TS_OBS__.disconnect(); } catch {}
        window.__AGY_LITE_TS_OBS__ = null;
      }
    }

    function renderTurnSummary() {
      if (!P.summary.enabled) {
        removeTurnSummary();
        return;
      }
      if (!document.getElementById(TS_STYLE_ID)) {
        const s = document.createElement('style');
        s.id = TS_STYLE_ID;
        s.textContent = \`
          .\${TS_CLS} {
            flex-basis: 100%;
            order: 99;
            display: block;
            margin-top: 2px;
            padding-left: 4px;
            font-size: 12px;
            line-height: 1.45;
            font-weight: 400;
            font-variant-numeric: tabular-nums;
            color: var(--muted-foreground, rgb(113, 113, 122));
            opacity: 0.82;
            user-select: text;
            cursor: default;
            white-space: normal;
          }
          .\${TS_CLS}[data-multi="1"] { cursor: pointer; }
          .\${TS_CLS}[data-multi="1"]:hover { opacity: 1; }
        \`;
        document.head.appendChild(s);
      }

      const m = location.pathname.match(UUID_RE) || location.href.match(UUID_RE);
      const convId =
        m && P.summary.conversations[m[0].toLowerCase()]
          ? m[0].toLowerCase()
          : P.summary.latestId;
      const turns = (convId && P.summary.conversations[convId]) || [];
      const toolbars = [...document.querySelectorAll('[data-testid="cascade-system-message-toolbar"]')];
      if (!toolbars.length || !turns.length) return;

      // Avoid shifting while the newest reply is still streaming.
      const userSteps = [...document.querySelectorAll('[data-testid="user-input-step"]')];
      let endOffset = 0;
      if (userSteps.length > 0) {
        const lastUser = userSteps[userSteps.length - 1];
        const lastBar = toolbars[toolbars.length - 1];
        if (lastBar.compareDocumentPosition(lastUser) & 4) endOffset = 1;
      }

      const usable = endOffset ? turns.slice(0, Math.max(0, turns.length - endOffset)) : turns;
      const count = Math.min(toolbars.length, usable.length);

      for (let i = 0; i < count; i++) {
        const tb = toolbars[toolbars.length - 1 - i];
        const row = tb.firstElementChild || tb;
        const turn = usable[usable.length - 1 - i];

        let el = row.querySelector('.' + TS_CLS);
        if (!el) {
          el = document.createElement('span');
          el.className = TS_CLS;
          el.setAttribute('data-scope', 'turn');
          el.addEventListener('click', (ev) => {
            if (el.getAttribute('data-multi') !== '1') return;
            ev.stopPropagation();
            const next = el.getAttribute('data-scope') === 'turn' ? 'last' : 'turn';
            el.setAttribute('data-scope', next);
            el.textContent = next === 'turn' ? el.dataset.turnText : el.dataset.lastText;
          });
          row.appendChild(el);
        }

        const scope = el.getAttribute('data-scope') === 'last' && turn.multi ? 'last' : 'turn';
        const display = scope === 'last' ? turn.lastText : turn.turnText;
        const multiAttr = turn.multi ? '1' : '0';

        if (
          el.dataset.turnText !== turn.turnText ||
          el.dataset.lastText !== turn.lastText ||
          el.title !== turn.title ||
          el.getAttribute('data-multi') !== multiAttr ||
          el.textContent !== display
        ) {
          el.dataset.turnText = turn.turnText;
          el.dataset.lastText = turn.lastText;
          el.title = turn.title;
          el.setAttribute('data-multi', multiAttr);
          el.textContent = display;
        }
      }

      for (let i = 0; i < toolbars.length - count; i++) {
        toolbars[i].querySelectorAll('.' + TS_CLS).forEach((n) => n.remove());
      }
    }

    window.__AGY_LITE_TS_RENDER__ = renderTurnSummary;
    if (P.summary.enabled) {
      renderTurnSummary();
      if (!window.__AGY_LITE_TS_OBS__) {
        let timer = null;
        const obs = new MutationObserver(() => {
          if (timer) return;
          timer = setTimeout(() => {
            timer = null;
            try { window.__AGY_LITE_TS_RENDER__?.(); } catch {}
          }, 280);
        });
        obs.observe(document.body, { childList: true, subtree: true });
        window.__AGY_LITE_TS_OBS__ = obs;
      }
    } else {
      removeTurnSummary();
    }

    // =================== 3. Tama Sakura / Cozy Kitten Glass Chrome ===================
    // Runs only when Tama Sakura (light) or Cozy Kitten (dark) is active and sakuraGlass is enabled.
    const SG_STYLE_ID = 'agy-sakura-glass-style';
    const SG_BACKDROP_ID = 'agy-sg-backdrop';
    const SG_VEIL_ID = 'agy-sg-veil';
    const SG_ANIM_ID = 'agy-sg-anim';

    function removeSakuraGlass() {
      document.getElementById(SG_STYLE_ID)?.remove();
      document.getElementById(SG_BACKDROP_ID)?.remove();
      document.getElementById(SG_VEIL_ID)?.remove();
      document.getElementById(SG_ANIM_ID)?.remove();
      document.querySelectorAll('[data-sg-sidebar], [data-sg-fade], [data-sg-native-wp], [data-sg-native-col], [data-sg-pane]').forEach((el) => {
        el.removeAttribute('data-sg-sidebar');
        el.removeAttribute('data-sg-fade');
        el.removeAttribute('data-sg-native-wp');
        el.removeAttribute('data-sg-native-col');
        el.removeAttribute('data-sg-pane');
      });
    }

    function detectGlassTheme() {
      const cs = getComputedStyle(document.body);
      const prim = (cs.getPropertyValue('--primary') || '').trim().toLowerCase();
      const bg = (cs.getPropertyValue('--background') || '').trim().toLowerCase();
      if (prim === '#b8561a' || prim === '#b85a1c' || bg === '#faf6f4') {
        return 'sakura-light';
      }
      if (prim === '#e7b77d' || bg === '#16141a' || bg === '#151218') {
        return 'kitten-dark';
      }
      return null;
    }

    function markSakuraStructure() {
      const allSidebars = [...document.querySelectorAll('.bg-sidebar')];
      for (const sb of allSidebars) {
        const isNested = allSidebars.some((other) => other !== sb && other.contains(sb));
        sb.setAttribute('data-sg-sidebar', isNested ? 'inner' : 'root');
      }
      for (const el of document.querySelectorAll('div.pointer-events-none')) {
        if (el.id === 'agy-lite-bg-layer' || el.id === 'agy-lite-bg-veil' || el.id === SG_BACKDROP_ID || el.id === SG_VEIL_ID || el.id === SG_ANIM_ID) continue;
        const r = el.getBoundingClientRect();
        if (r.width < 150 || r.height > 100) continue;
        if ((getComputedStyle(el).backgroundImage || '').includes('linear-gradient')) {
          el.setAttribute('data-sg-fade', '1');
        }
      }
      // Make main/aux wrappers transparent so full-window backdrop shows continuously behind sidebar + chat.
      const conv = document.querySelector('[data-testid="conversation-view"]');
      if (conv) {
        let cur = conv.parentElement;
        while (cur && cur !== document.body && cur !== document.documentElement) {
          const cs = getComputedStyle(cur);
          if (
            cur.classList.contains('browser-hole-opaque') ||
            (cs.backgroundColor !== 'rgba(0, 0, 0, 0)' && cs.backgroundColor !== 'transparent')
          ) {
            cur.setAttribute('data-sg-pane', 'main');
          }
          cur = cur.parentElement;
        }
      }
      document.querySelectorAll('.browser-hole-opaque, .browser-hole-opaque > div, .flex-grow.basis-0.overflow-hidden').forEach((el) => {
        el.setAttribute('data-sg-pane', 'main');
      });

      // Reuse ONLY Antigravity's native theme wallpaper blob AND animated chatColumn SVG
      // inside the .-z-10.pointer-events-none backdrop layer (never match file/image previews!).
      const isNativeWallpaperNode = (img) =>
        img.id !== SG_ANIM_ID && Boolean(img.closest('.-z-10.pointer-events-none'));

      const nativeImgs = [...document.querySelectorAll('img')].filter((img) => {
        if (!isNativeWallpaperNode(img)) return false;
        const src = img.getAttribute('src') || '';
        const r = img.getBoundingClientRect();
        return src.startsWith('blob:') && r.width > 300 && r.height > 200;
      });
      document.querySelectorAll('[data-sg-native-wp]').forEach((el) => {
        if (!nativeImgs.includes(el)) el.removeAttribute('data-sg-native-wp');
      });
      nativeImgs.forEach((img) => img.setAttribute('data-sg-native-wp', '1'));

      const nativeColImgs = [...document.querySelectorAll('img')].filter((img) => {
        if (!isNativeWallpaperNode(img)) return false;
        const src = img.getAttribute('src') || '';
        const r = img.getBoundingClientRect();
        return src.startsWith('data:image/svg+xml') && r.width > 200 && r.height > 200;
      });
      document.querySelectorAll('[data-sg-native-col]').forEach((el) => {
        if (!nativeColImgs.includes(el)) el.removeAttribute('data-sg-native-col');
      });
      nativeColImgs.forEach((img) => img.setAttribute('data-sg-native-col', '1'));

      return {
        blobUrl: nativeImgs[0]?.src || '',
        animSrc: nativeColImgs[0]?.getAttribute('src') || '',
        animOpacity: nativeColImgs[0]?.style.opacity || '',
      };
    }

    function syncSakuraGlass() {
      const themeKind = P.sakuraGlass ? detectGlassTheme() : null;
      if (!themeKind) {
        removeSakuraGlass();
        return false;
      }
      const isDark = themeKind === 'kitten-dark';
      const nativeAssets = !P.bg.active ? markSakuraStructure() : { blobUrl: '', animSrc: '', animOpacity: '' };
      const nativeBlobUrl = nativeAssets.blobUrl;
      const nativeAnimSrc = nativeAssets.animSrc;
      const useFullBackdrop = Boolean(!P.bg.active && nativeBlobUrl);

      if (useFullBackdrop) {
        let bd = document.getElementById(SG_BACKDROP_ID);
        if (!bd) {
          bd = document.createElement('div');
          bd.id = SG_BACKDROP_ID;
          document.body.prepend(bd);
        }
        let veil = document.getElementById(SG_VEIL_ID);
        if (!veil) {
          veil = document.createElement('div');
          veil.id = SG_VEIL_ID;
          bd.after(veil);
        }
        const urlCss = 'url("' + nativeBlobUrl + '")';
        if (bd.style.backgroundImage !== urlCss) bd.style.backgroundImage = urlCss;

        if (nativeAnimSrc) {
          let anim = document.getElementById(SG_ANIM_ID);
          if (!anim) {
            anim = document.createElement('img');
            anim.id = SG_ANIM_ID;
            anim.alt = '';
            anim.setAttribute('aria-hidden', 'true');
            veil.after(anim);
          }
          if (anim.getAttribute('src') !== nativeAnimSrc) anim.setAttribute('src', nativeAnimSrc);
          const targetAnimOp = nativeAssets.animOpacity || (isDark ? '0.92' : '0.94');
          if (anim.style.opacity !== targetAnimOp) anim.style.opacity = targetAnimOp;
        } else {
          document.getElementById(SG_ANIM_ID)?.remove();
        }
      } else {
        document.getElementById(SG_BACKDROP_ID)?.remove();
        document.getElementById(SG_VEIL_ID)?.remove();
        document.getElementById(SG_ANIM_ID)?.remove();
      }

      const palette = isDark
        ? {
            accent: '#e7b77d',
            accentGlow: 'rgba(231, 183, 125, 0.28)',
            haloGlow: 'rgba(148, 188, 230, 0.14)',
            glassCard: 'rgba(22, 19, 27, 0.51)',
            glassComposer: 'rgba(20, 17, 25, 0.58)',
            glassSidebarBg: 'linear-gradient(175deg, rgba(36, 28, 26, 0.35) 0%, rgba(20, 18, 26, 0.29) 55%, rgba(18, 19, 28, 0.35) 100%)',
            glassCode: 'rgba(18, 16, 23, 0.59)',
            chipBg: 'rgba(255, 244, 232, 0.09)',
            chipBorder: 'rgba(255, 235, 215, 0.12)',
            hairline: 'rgba(244, 228, 212, 0.13)',
            topHighlight: 'rgba(255, 242, 224, 0.09)',
            hoverRow: 'rgba(231, 183, 125, 0.12)',
            activeRow: 'rgba(231, 183, 125, 0.17)',
            thumbColor: 'rgba(232, 214, 196, 0.29)',
            thumbHover: 'rgba(231, 183, 125, 0.53)',
            proseShadow: '0 1px 11px rgba(9, 7, 13, 0.79), 0 0 2.5px rgba(9, 7, 13, 0.62)',
            backdropOpacity: '0.92',
            backdropFilter: 'brightness(1.12) contrast(1.02) saturate(1.04)',
            veilBg: 'linear-gradient(180deg, rgba(16, 13, 20, 0.13) 0%, rgba(16, 13, 20, 0.05) 62%, rgba(16, 13, 20, 0.095) 100%)',
          }
        : {
            accent: '#b8561a',
            accentGlow: 'rgba(184, 86, 26, 0.20)',
            haloGlow: 'rgba(235, 150, 172, 0.20)',
            glassCard: 'rgba(255, 252, 251, 0.64)',
            glassComposer: 'rgba(255, 253, 252, 0.72)',
            glassSidebarBg: 'linear-gradient(175deg, rgba(255, 248, 246, 0.42) 0%, rgba(252, 245, 243, 0.34) 55%, rgba(244, 247, 252, 0.40) 100%)',
            glassCode: 'rgba(252, 248, 246, 0.68)',
            chipBg: 'rgba(120, 74, 82, 0.065)',
            chipBorder: 'rgba(120, 74, 82, 0.11)',
            hairline: 'rgba(130, 88, 92, 0.14)',
            topHighlight: 'rgba(255, 255, 255, 0.88)',
            hoverRow: 'rgba(184, 86, 26, 0.08)',
            activeRow: 'rgba(184, 86, 26, 0.12)',
            thumbColor: 'rgba(160, 110, 115, 0.30)',
            thumbHover: 'rgba(184, 86, 26, 0.48)',
            proseShadow: '0 0 8px rgba(255, 252, 250, 0.88), 0 0 2px rgba(255, 252, 250, 0.72)',
            backdropOpacity: '0.56',
            backdropFilter: 'brightness(1.04) contrast(1.02) saturate(1.06)',
            veilBg: 'linear-gradient(180deg, rgba(252, 248, 246, 0.34) 0%, rgba(252, 248, 246, 0.22) 60%, rgba(252, 248, 246, 0.28) 100%)',
          };
      const {
        accent, accentGlow, haloGlow,
        glassCard, glassComposer, glassSidebarBg, glassCode,
        chipBg, chipBorder, hairline, topHighlight,
        hoverRow, activeRow, thumbColor, thumbHover, proseShadow,
        backdropOpacity, backdropFilter, veilBg,
      } = palette;
      const sakuraGlow = haloGlow;

      let sgStyle = document.getElementById(SG_STYLE_ID);
      if (!sgStyle) {
        sgStyle = document.createElement('style');
        sgStyle.id = SG_STYLE_ID;
        document.head.appendChild(sgStyle);
      }
      const backdropCss = useFullBackdrop
        ? \`
        body {
          background-color: transparent !important;
          position: relative !important;
          isolation: isolate !important;
        }
        #\${SG_BACKDROP_ID} {
          position: fixed;
          inset: 0;
          z-index: -3;
          pointer-events: none;
          background-size: cover;
          background-position: center;
          background-repeat: no-repeat;
          opacity: \${backdropOpacity};
          filter: \${backdropFilter};
        }
        #\${SG_VEIL_ID} {
          position: fixed;
          inset: 0;
          z-index: -2;
          pointer-events: none;
          background: \${veilBg};
        }
        #\${SG_ANIM_ID} {
          position: fixed;
          inset: 0;
          width: 100vw;
          height: 100vh;
          object-fit: cover;
          object-position: center;
          z-index: -1;
          pointer-events: none;
          user-select: none;
        }
        .agy-shell,
        .agy-inset-shell,
        .browser-hole-opaque,
        .browser-hole-opaque > div,
        [data-sg-pane="main"],
        [data-testid="conversation-view"] {
          background-color: transparent !important;
          box-shadow: none !important;
        }
        .-z-10.pointer-events-none [data-sg-native-wp="1"],
        .-z-10.pointer-events-none [data-sg-native-col="1"] {
          opacity: 0 !important;
        }
      \`
        : '';

      const nextCss = \`
        \${backdropCss}
        /* Refined CJK + Latin reading rhythm */
        [data-testid="conversation-view"] {
          font-family: "Google Sans Flex", "Google Sans", "PingFang SC", "Hiragino Sans GB", "Noto Sans CJK SC", system-ui, -apple-system, sans-serif;
        }
        [data-testid="agent-response"] p,
        [data-testid="agent-response"] li {
          line-height: 1.68;
          text-shadow: \${proseShadow};
        }
        [data-testid="agent-response"] h1,
        [data-testid="agent-response"] h2,
        [data-testid="agent-response"] h3 {
          letter-spacing: -0.015em;
          text-shadow: \${proseShadow};
        }

        /* Seamless edge-to-edge native wallpaper chrome */
        .agy-inset-shell [class*="bg-[var(--shell-canvas)]"] {
          background-color: transparent !important;
        }
        [data-sg-fade="1"] {
          background: transparent !important;
          background-image: none !important;
        }

        /* Frosted sidebar rail harmonized with theme */
        [data-sg-sidebar="root"] {
          background: \${glassSidebarBg} !important;
          backdrop-filter: blur(15px) saturate(1.20) !important;
          -webkit-backdrop-filter: blur(15px) saturate(1.20) !important;
          border-right: 1px solid \${hairline} !important;
        }
        [data-sg-sidebar="inner"],
        [data-testid="conversation-list-sidebar"] .bg-sidebar {
          background-color: transparent !important;
          backdrop-filter: none !important;
          box-shadow: none !important;
        }

        /* Sidebar top toolbar icons (collapse, back/forward, search) */
        [data-sg-sidebar="root"] [data-testid="sidebar-toggle"],
        [data-sg-sidebar="root"] [data-testid="sidebar-search-button"] {
          border-radius: 9px !important;
          transition: background-color 0.16s ease, color 0.16s ease !important;
        }
        [data-sg-sidebar="root"] [data-testid="sidebar-toggle"]:hover,
        [data-sg-sidebar="root"] [data-testid="sidebar-search-button"]:hover {
          background-color: \${hoverRow} !important;
          color: \${accent} !important;
        }

        /* Top navigation items: 新建对话 / 自动化 / 插件 */
        [data-testid="sidebar-navigation-items"] {
          padding-bottom: 10px !important;
          margin-bottom: 6px !important;
          border-bottom: 1px solid \${hairline} !important;
          gap: 3px !important;
        }
        [data-testid="new-conversation-button"] {
          background-color: \${isDark ? 'rgba(231, 183, 125, 0.11)' : 'rgba(255, 252, 251, 0.78)'} !important;
          backdrop-filter: blur(14px) saturate(1.2) !important;
          -webkit-backdrop-filter: blur(14px) saturate(1.2) !important;
          border: 1px solid \${isDark ? 'rgba(231, 183, 125, 0.22)' : 'rgba(184, 86, 26, 0.18)'} !important;
          box-shadow: inset 0 1px 0 \${topHighlight}, 0 2px 10px \${sakuraGlow} !important;
          border-radius: 11px !important;
          transition: transform 0.16s ease, box-shadow 0.2s ease, border-color 0.2s ease, background-color 0.18s ease !important;
        }
        [data-testid="new-conversation-button"]:hover {
          background-color: \${isDark ? 'rgba(231, 183, 125, 0.17)' : 'rgba(255, 252, 251, 0.92)'} !important;
          border-color: \${accentGlow} !important;
          box-shadow: inset 0 1px 0 \${topHighlight}, 0 4px 16px \${sakuraGlow} !important;
          transform: translateY(-0.5px);
        }
        [data-testid="new-conversation-button"] svg {
          color: \${accent} !important;
        }
        [data-testid="new-conversation-shortcut"] {
          opacity: 0.62 !important;
          font-size: 11px !important;
          letter-spacing: 0.02em !important;
        }
        [data-testid="automations-button"],
        [data-testid="plugins-button"] {
          border-radius: 10px !important;
          border: 1px solid transparent !important;
          transition: background-color 0.16s ease, border-color 0.16s ease, transform 0.16s ease !important;
        }
        [data-testid="automations-button"]:hover,
        [data-testid="plugins-button"]:hover {
          background-color: \${hoverRow} !important;
          border-color: \${hairline} !important;
        }
        [data-testid="automations-button"] svg,
        [data-testid="plugins-button"] svg {
          opacity: 0.85;
          transition: color 0.16s ease, opacity 0.16s ease !important;
        }
        [data-testid="automations-button"]:hover svg,
        [data-testid="plugins-button"]:hover svg {
          color: \${accent} !important;
          opacity: 1;
        }

        /* Section headers: 项目 / 对话 */
        [data-sg-sidebar="root"] [class*="group/section-header"] {
          font-size: 11px !important;
          font-weight: 600 !important;
          letter-spacing: 0.06em !important;
          text-transform: uppercase !important;
          color: \${isDark ? 'rgba(242, 233, 223, 0.78)' : 'rgba(40, 33, 36, 0.76)'} !important;
          background-color: \${isDark ? 'rgba(22, 19, 27, 0.45)' : 'rgba(255, 250, 248, 0.52)'} !important;
          backdrop-filter: blur(10px) !important;
          -webkit-backdrop-filter: blur(10px) !important;
          border-radius: 7px !important;
          margin-top: 8px !important;
          padding-bottom: 4px !important;
        }

        /* Project folder rows: benchmark / gemini / another */
        [data-testid="conversation-list-sidebar"] .bg-sidebar button {
          background-color: transparent !important;
          backdrop-filter: none !important;
          box-shadow: none !important;
          border-radius: 9px !important;
          transition: background-color 0.16s ease, color 0.16s ease !important;
        }
        [data-testid="conversation-list-sidebar"] .bg-sidebar button:hover {
          background-color: \${hoverRow} !important;
        }
        [data-testid="conversation-list-sidebar"] .bg-sidebar button svg {
          color: \${accent} !important;
          opacity: 0.82 !important;
        }

        /* Conversation rows */
        [data-testid="conversation-row-sidebar"] {
          border-radius: 10px !important;
          border: 1px solid transparent !important;
          font-variant-numeric: tabular-nums !important;
          transition: background-color 0.16s ease, border-color 0.16s ease, box-shadow 0.18s ease !important;
        }
        [data-testid="conversation-row-sidebar"]:hover {
          background-color: \${hoverRow} !important;
        }
        [data-testid="conversation-row-sidebar"][aria-current="page"],
        [data-testid="conversation-row-sidebar"][data-active="true"],
        [data-testid="conversation-row-sidebar"][data-selected="true"] {
          background-color: \${activeRow} !important;
          border-color: \${hairline} !important;
          box-shadow: inset 3px 0 0 \${accent} !important;
        }

        /* Bottom footer dock: 设置 */
        [data-sg-sidebar="root"] > div:last-child {
          margin-top: 6px !important;
          padding-top: 8px !important;
          border-top: 1px solid \${hairline} !important;
        }
        [data-sg-sidebar="root"] > div:last-child button,
        [data-sg-sidebar="root"] > div:last-child a {
          border-radius: 10px !important;
          border: 1px solid transparent !important;
          transition: background-color 0.16s ease, border-color 0.16s ease !important;
        }
        [data-sg-sidebar="root"] > div:last-child button:hover,
        [data-sg-sidebar="root"] > div:last-child a:hover {
          background-color: \${hoverRow} !important;
          border-color: \${hairline} !important;
        }
        [data-sg-sidebar="root"] > div:last-child button:hover svg,
        [data-sg-sidebar="root"] > div:last-child a:hover svg {
          color: \${accent} !important;
        }

        /* Signature floating glass composer with warm amber/sakura focus halo */
        .surface-composer {
          background: transparent !important;
          background-color: transparent !important;
          border: none !important;
          box-shadow: none !important;
          padding: 0 !important;
        }
        .surface-composer-card {
          background-color: \${glassComposer} !important;
          backdrop-filter: blur(22px) saturate(1.28) !important;
          -webkit-backdrop-filter: blur(22px) saturate(1.28) !important;
          border: 1px solid \${hairline} !important;
          border-radius: 20px !important;
          box-shadow:
            inset 0 1px 0 \${topHighlight},
            0 8px 30px rgba(0, 0, 0, \${isDark ? '0.32' : '0.07'}),
            0 2px 12px \${sakuraGlow} !important;
          transition: border-color 0.22s ease, box-shadow 0.22s ease, background-color 0.22s ease !important;
        }
        .surface-composer-card:focus-within {
          border-color: \${accentGlow} !important;
          box-shadow:
            inset 0 1px 0 \${topHighlight},
            0 0 0 2px \${accentGlow},
            0 12px 34px \${sakuraGlow} !important;
        }

        /* Frosted porcelain / dusk-plum user bubbles */
        .agy-user-bubble-frame {
          background: transparent !important;
          padding: 0 !important;
        }
        [data-testid="user-message-bubble"] {
          background-color: \${glassCard} !important;
          backdrop-filter: blur(16px) saturate(1.2) !important;
          -webkit-backdrop-filter: blur(16px) saturate(1.2) !important;
          border: 1px solid \${hairline} !important;
          border-radius: 16px !important;
          box-shadow: inset 0 1px 0 \${topHighlight}, 0 4px 16px rgba(0, 0, 0, \${isDark ? '0.20' : '0.04'}) !important;
        }

        /* Frosted code blocks & sakura-tinted inline code chips */
        [data-testid="conversation-view"] pre {
          background-color: \${glassCode} !important;
          backdrop-filter: blur(14px) saturate(1.15) !important;
          -webkit-backdrop-filter: blur(14px) saturate(1.15) !important;
          border: 1px solid \${hairline} !important;
          border-radius: 12px !important;
          box-shadow: inset 0 1px 0 \${topHighlight} !important;
        }
        [data-testid="conversation-view"] code:not(pre code) {
          background-color: \${chipBg} !important;
          border: 1px solid \${chipBorder} !important;
          border-radius: 6px !important;
          padding: 0.08em 0.36em !important;
        }

        /* Slim sakura-tinted scrollbar */
        ::-webkit-scrollbar {
          width: 7px;
          height: 7px;
        }
        ::-webkit-scrollbar-track {
          background: transparent;
        }
        ::-webkit-scrollbar-thumb {
          background: \${thumbColor};
          border-radius: 999px;
        }
        ::-webkit-scrollbar-thumb:hover {
          background: \${thumbHover};
        }
        [data-testid="overlay-scrollbar-thumb"] {
          background-color: \${thumbColor} !important;
          border-radius: 999px !important;
        }
      \`;
      if (sgStyle.textContent !== nextCss) sgStyle.textContent = nextCss;
      markSakuraStructure();
      return true;
    }

    window.__AGY_SAKURA_GLASS_SYNC__ = syncSakuraGlass;
    const sakuraOn = syncSakuraGlass();

    if (!window.__AGY_SAKURA_GLASS_OBS__) {
      let sgTimer = null;
      const sgObs = new MutationObserver(() => {
        if (sgTimer) return;
        sgTimer = setTimeout(() => {
          sgTimer = null;
          try { window.__AGY_SAKURA_GLASS_SYNC__?.(); } catch {}
        }, 200);
      });
      sgObs.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style'] });
      window.__AGY_SAKURA_GLASS_OBS__ = sgObs;
    }

    // =================== 2. Custom Background ===================
    const BG_STYLE_ID = 'agy-lite-bg-style';
    const BG_LAYER_ID = 'agy-lite-bg-layer';
    const BG_VEIL_ID = 'agy-lite-bg-veil';
    const B = P.bg;

    function removeBg() {
      document.getElementById(BG_STYLE_ID)?.remove();
      document.getElementById(BG_LAYER_ID)?.remove();
      document.getElementById(BG_VEIL_ID)?.remove();
      if (window.__AGY_LITE_BG_RO__) {
        try { window.__AGY_LITE_BG_RO__.disconnect(); } catch {}
        window.__AGY_LITE_BG_RO__ = null;
      }
      if (window.__AGY_LITE_BG_OBS__) {
        try { window.__AGY_LITE_BG_OBS__.disconnect(); } catch {}
        window.__AGY_LITE_BG_OBS__ = null;
      }
      document.querySelectorAll('[data-agy-bg-pane], [data-agy-bg-sidebar], [data-agy-bg-fade]').forEach((el) => {
        el.removeAttribute('data-agy-bg-pane');
        el.removeAttribute('data-agy-bg-sidebar');
        el.removeAttribute('data-agy-bg-fade');
      });
    }

    if (!B.active) {
      removeBg();
      return { summary: P.summary.enabled, sakuraGlass: sakuraOn, bg: false };
    }

    let bgStyle = document.getElementById(BG_STYLE_ID);
    if (!bgStyle) {
      bgStyle = document.createElement('style');
      bgStyle.id = BG_STYLE_ID;
      document.head.appendChild(bgStyle);
    }

    let bgLayer = document.getElementById(BG_LAYER_ID);
    if (!bgLayer) {
      bgLayer = document.createElement('div');
      bgLayer.id = BG_LAYER_ID;
      document.body.prepend(bgLayer);
    }

    let bgVeil = document.getElementById(BG_VEIL_ID);
    if (!bgVeil) {
      bgVeil = document.createElement('div');
      bgVeil.id = BG_VEIL_ID;
      bgLayer.after(bgVeil);
    }

    function markBgStructure() {
      const conv = document.querySelector('[data-testid="conversation-view"]');
      if (conv) {
        let cur = conv.parentElement;
        while (cur && cur !== document.body && cur !== document.documentElement) {
          const cs = getComputedStyle(cur);
          if (
            cur.classList.contains('browser-hole-opaque') ||
            (cs.backgroundColor !== 'rgba(0, 0, 0, 0)' && cs.backgroundColor !== 'transparent')
          ) {
            cur.setAttribute('data-agy-bg-pane', 'main');
          }
          cur = cur.parentElement;
        }
      }
      document.querySelectorAll('.browser-hole-opaque, .browser-hole-opaque > div').forEach((el) => {
        el.setAttribute('data-agy-bg-pane', 'main');
      });
      document.querySelectorAll('.flex-grow.basis-0.overflow-hidden').forEach((el) => {
        el.setAttribute('data-agy-bg-pane', 'aux');
      });

      const allSidebars = [...document.querySelectorAll('.bg-sidebar')];
      for (const sb of allSidebars) {
        const isNested = allSidebars.some((other) => other !== sb && other.contains(sb));
        sb.setAttribute('data-agy-bg-sidebar', isNested ? 'inner' : 'root');
      }

      for (const el of document.querySelectorAll('div.pointer-events-none')) {
        if (el.id === BG_LAYER_ID || el.id === BG_VEIL_ID) continue;
        const r = el.getBoundingClientRect();
        if (r.width < 150 || r.height > 100) continue;
        const bgImg = getComputedStyle(el).backgroundImage || '';
        if (bgImg.includes('linear-gradient')) {
          el.setAttribute('data-agy-bg-fade', '1');
        }
      }
    }

    function syncBgBounds() {
      if (B.scope === 'chat') {
        const sb = document.querySelector('[data-agy-bg-sidebar="root"]') || document.querySelector('.bg-sidebar');
        const left = sb ? Math.max(0, Math.round(sb.getBoundingClientRect().right)) : 0;
        bgLayer.style.left = left + 'px';
        bgVeil.style.left = left + 'px';
      } else {
        bgLayer.style.left = '0px';
        bgVeil.style.left = '0px';
      }
    }

    function applyBgCss(isDark) {
      const surf = B.surfaceOpacity;
      const veilAlpha = Math.max(0, Math.min(1, 1 - B.opacity));
      const veilColor = isDark
        ? \`rgba(12, 12, 15, \${veilAlpha.toFixed(3)})\`
        : \`rgba(255, 255, 255, \${veilAlpha.toFixed(3)})\`;
      const sidebarRootBg =
        B.scope === 'chat'
          ? isDark
            ? 'rgb(24, 24, 27)'
            : 'rgb(250, 250, 250)'
          : isDark
            ? \`rgba(16, 16, 20, \${(surf * 0.42).toFixed(3)})\`
            : \`rgba(255, 255, 255, \${(surf * 0.42).toFixed(3)})\`;
      const cardBg = isDark
        ? \`rgba(24, 24, 28, \${Math.min(0.92, surf * 0.85).toFixed(3)})\`
        : \`rgba(255, 255, 255, \${Math.min(0.92, surf * 0.88).toFixed(3)})\`;
      const softBorder = isDark ? 'rgba(255, 255, 255, 0.14)' : 'rgba(24, 24, 27, 0.12)';
      const dividerBorder = isDark ? 'rgba(255, 255, 255, 0.08)' : 'rgba(24, 24, 27, 0.07)';
      const chipBg = isDark ? 'rgba(24, 24, 28, 0.50)' : 'rgba(255, 255, 255, 0.58)';
      const scale = B.blur > 0 ? 'scale(1.06)' : 'none';
      const blurCss = B.blur > 0 ? \`blur(\${B.blur}px)\` : 'none';

      bgStyle.textContent = \`
        body {
          background-color: transparent !important;
          position: relative !important;
          isolation: isolate !important;
        }
        #\${BG_LAYER_ID} {
          position: fixed;
          inset: 0;
          z-index: -2;
          pointer-events: none;
          background-image: url("\${B.imageUrl}");
          background-size: \${B.fit};
          background-position: \${B.position};
          background-repeat: no-repeat;
          opacity: 1;
          filter: \${blurCss};
          transform: \${scale};
          transform-origin: center;
          transition: filter 0.2s ease;
        }
        #\${BG_VEIL_ID} {
          position: fixed;
          inset: 0;
          z-index: -1;
          pointer-events: none;
          background: \${veilColor};
          transition: background 0.2s ease;
        }
        .agy-shell,
        .agy-inset-shell,
        .agy-inset-shell [class*="bg-[var(--shell-canvas)]"],
        .browser-hole-opaque,
        .browser-hole-opaque > div,
        [data-agy-bg-pane="main"],
        [data-agy-bg-pane="aux"],
        [data-testid="conversation-view"] {
          background-color: transparent !important;
          box-shadow: none !important;
        }
        [data-agy-bg-sidebar="root"] {
          background-color: \${sidebarRootBg} !important;
          backdrop-filter: \${B.scope === 'all' ? 'blur(10px)' : 'none'} !important;
          border-right: 1px solid \${dividerBorder} !important;
        }
        [data-agy-bg-sidebar="inner"],
        [data-testid="conversation-list-sidebar"] .bg-sidebar,
        [data-testid="conversation-list-sidebar"] .bg-sidebar button {
          background-color: transparent !important;
          backdrop-filter: none !important;
          box-shadow: none !important;
        }
        [data-agy-bg-fade="1"] {
          background: transparent !important;
          background-image: none !important;
        }
        .surface-composer {
          background: transparent !important;
          background-color: transparent !important;
          box-shadow: none !important;
          border: none !important;
          padding: 0 !important;
        }
        .surface-composer-card {
          background-color: \${cardBg} !important;
          backdrop-filter: blur(14px) !important;
          border: 1px solid \${softBorder} !important;
          box-shadow: 0 4px 20px rgba(0, 0, 0, \${isDark ? '0.28' : '0.07'}) !important;
        }
        [data-testid="user-message-bubble"],
        [data-testid="new-conversation-button"] {
          background-color: \${cardBg} !important;
          backdrop-filter: blur(10px) !important;
          border-color: \${softBorder} !important;
          box-shadow: none !important;
        }
        .agy-user-bubble-frame {
          background: transparent !important;
          padding: 0 !important;
        }
        [data-testid="conversation-view"] code:not(pre code) {
          background-color: \${chipBg} !important;
        }
      \`;
    }

    let lastDark = document.body.classList.contains('theme-dark');
    applyBgCss(lastDark);
    markBgStructure();
    syncBgBounds();

    window.__AGY_LITE_BG_SYNC__ = () => {
      const nowDark = document.body.classList.contains('theme-dark');
      if (nowDark !== lastDark) {
        lastDark = nowDark;
        applyBgCss(nowDark);
      }
      markBgStructure();
      syncBgBounds();
    };

    if (!window.__AGY_LITE_BG_RO__) {
      const ro = new ResizeObserver(() => {
        try { syncBgBounds(); } catch {}
      });
      ro.observe(document.body);
      window.__AGY_LITE_BG_RO__ = ro;
    }

    if (window.__AGY_LITE_BG_OBS__) {
      try { window.__AGY_LITE_BG_OBS__.disconnect(); } catch {}
    }
    let bgTimer = null;
    const bgObs = new MutationObserver(() => {
      if (bgTimer) return;
      bgTimer = setTimeout(() => {
        bgTimer = null;
        try { window.__AGY_LITE_BG_SYNC__?.(); } catch {}
      }, 180);
    });
    bgObs.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
    window.__AGY_LITE_BG_OBS__ = bgObs;

    return { summary: P.summary.enabled, bg: true };
  })()`;
}

class CdpSession {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.seq = 0;
    this.pending = new Map();
  }

  connect() {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.wsUrl);
      this.ws = ws;
      const cleanup = () => {
        ws.removeEventListener('open', onOpen);
        ws.removeEventListener('error', onErr);
      };
      const onOpen = () => {
        cleanup();
        resolve(this);
      };
      const onErr = (err) => {
        cleanup();
        reject(err instanceof Error ? err : new Error('WebSocket error'));
      };
      ws.addEventListener('open', onOpen);
      ws.addEventListener('error', onErr);
      ws.addEventListener('message', (ev) => {
        let msg;
        try {
          msg = JSON.parse(String(ev.data));
        } catch {
          return;
        }
        if (msg.id && this.pending.has(msg.id)) {
          const { resolve: res, reject: rej } = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          if (msg.error) rej(new Error(msg.error.message || 'CDP error'));
          else res(msg.result);
        }
      });
      ws.addEventListener('close', () => {
        for (const { reject: rej } of this.pending.values()) rej(new Error('WebSocket closed'));
        this.pending.clear();
        this.ws = null;
      });
    });
  }

  isOpen() {
    return this.ws && this.ws.readyState === WebSocket.OPEN;
  }

  eval(expression) {
    if (!this.isOpen()) return Promise.reject(new Error('Socket closed'));
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(
        JSON.stringify({
          id,
          method: 'Runtime.evaluate',
          params: { expression, returnByValue: true },
        }),
      );
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error('CDP timeout'));
        }
      }, 4000);
    });
  }

  close() {
    try {
      this.ws?.close();
    } catch {}
    this.ws = null;
  }
}

async function listAppPages(port) {
  const res = await fetch(`http://127.0.0.1:${port}/json/list`, {
    signal: AbortSignal.timeout(1500),
  });
  if (!res.ok) return [];
  const targets = await res.json();
  return targets.filter(
    (t) =>
      t.type === 'page' &&
      t.webSocketDebuggerUrl &&
      /^https?:\/\/127\.0\.0\.1:/i.test(String(t.url || '')),
  );
}

const sessions = new Map();
let broadcastTimer = null;

function broadcastSoon() {
  if (broadcastTimer) return;
  broadcastTimer = setTimeout(() => {
    broadcastTimer = null;
    syncCdp(true).catch(() => {});
  }, 40);
}

async function syncCdp(force = false) {
  const port = readActiveCdpPort();
  if (!port) {
    for (const s of sessions.values()) s.session.close();
    sessions.clear();
    return;
  }

  let pages = [];
  try {
    pages = await listAppPages(port);
  } catch {
    for (const s of sessions.values()) s.session.close();
    sessions.clear();
    return;
  }

  const alive = new Set(pages.map((p) => p.webSocketDebuggerUrl));
  for (const [url, entry] of sessions) {
    if (!alive.has(url) || !entry.session.isOpen()) {
      entry.session.close();
      sessions.delete(url);
    }
  }
  if (!pages.length) return;

  const turnData = scanTranscripts();
  const sig = `${config.updatedAt}:${imageServerPort}:${Boolean(getImagePath())}:${turnData.sig}`;
  const expr = buildInjectExpr(turnData);

  for (const page of pages) {
    const wsUrl = page.webSocketDebuggerUrl;
    let entry = sessions.get(wsUrl);
    if (!entry) {
      const session = new CdpSession(wsUrl);
      try {
        await session.connect();
        entry = { session, lastSig: '', lastUrl: '' };
        sessions.set(wsUrl, entry);
      } catch {
        continue;
      }
    }
    if (!force && entry.lastSig === sig && entry.lastUrl === page.url) continue;
    try {
      await entry.session.eval(expr);
      entry.lastSig = sig;
      entry.lastUrl = page.url;
    } catch {
      entry.session.close();
      sessions.delete(wsUrl);
    }
  }
}

function getStatusPayload() {
  const imgPath = getImagePath();
  return {
    config,
    hasImage: Boolean(imgPath),
    cdpPort: readActiveCdpPort(),
    configDir: CONFIG_DIR,
    previewUrl: imgPath ? `/api/image?v=${config.updatedAt}` : '',
  };
}

async function startSidecarUi() {
  // Dynamically import sidecar_sdk so `--dump` / `--once` work outside sidecar host.
  const { SidecarApp, Response } = await import('sidecar_sdk');
  const app = new SidecarApp();

  app.page('/', () => fs.readFileSync(HTML_PATH, 'utf8'));
  app.api('/api/config', async () => getStatusPayload(), 'GET');

  app.api('/api/config', async (data) => {
    saveConfig(data);
    await syncCdp(true);
    return getStatusPayload();
  }, 'POST');

  app.api('/api/upload', async (data) => {
    const dataUrl = typeof data?.dataUrl === 'string' ? data.dataUrl : '';
    const m = dataUrl.match(/^data:(image\/[a-z0-9+.-]+);base64,(.+)$/i);
    if (!m) {
      return new Response(JSON.stringify({ error: '请选择有效的图片文件（PNG/JPG/WebP/GIF/AVIF）' }), {
        contentType: 'application/json',
        status: 400,
      });
    }
    const ext = MIME_TO_EXT[m[1].toLowerCase()];
    if (!ext) {
      return new Response(JSON.stringify({ error: `不支持的图片格式: ${m[1]}` }), {
        contentType: 'application/json',
        status: 400,
      });
    }
    const buf = Buffer.from(m[2], 'base64');
    if (buf.length > MAX_UPLOAD_BYTES) {
      return new Response(JSON.stringify({ error: '图片过大，请控制在 25MB 以内' }), {
        contentType: 'application/json',
        status: 400,
      });
    }
    const fileName = `wallpaper${ext}`;
    fs.writeFileSync(path.join(CONFIG_DIR, fileName), buf);
    removeOldWallpapers(fileName);
    saveConfig({ imageFile: fileName, bgEnabled: true });
    await syncCdp(true);
    return getStatusPayload();
  }, 'POST');

  app.api('/api/set-path', async (data) => {
    let rawPath = typeof data?.filePath === 'string' ? data.filePath.trim() : '';
    if (!rawPath) {
      return new Response(JSON.stringify({ error: '请输入图片文件路径' }), {
        contentType: 'application/json',
        status: 400,
      });
    }
    rawPath = rawPath.replace(/^['"]|['"]$/g, '');
    if (rawPath.startsWith('~/')) rawPath = path.join(os.homedir(), rawPath.slice(2));
    const ext = path.extname(rawPath).toLowerCase();
    if (!ALLOWED_EXTS[ext]) {
      return new Response(JSON.stringify({ error: '仅支持 PNG / JPG / WebP / GIF / AVIF / BMP 图片' }), {
        contentType: 'application/json',
        status: 400,
      });
    }
    if (!fs.existsSync(rawPath) || !fs.statSync(rawPath).isFile()) {
      return new Response(JSON.stringify({ error: '找不到该文件，请检查路径' }), {
        contentType: 'application/json',
        status: 404,
      });
    }
    if (fs.statSync(rawPath).size > MAX_UPLOAD_BYTES) {
      return new Response(JSON.stringify({ error: '图片过大，请控制在 25MB 以内' }), {
        contentType: 'application/json',
        status: 400,
      });
    }
    const fileName = `wallpaper${ext}`;
    fs.copyFileSync(rawPath, path.join(CONFIG_DIR, fileName));
    removeOldWallpapers(fileName);
    saveConfig({ imageFile: fileName, bgEnabled: true });
    await syncCdp(true);
    return getStatusPayload();
  }, 'POST');

  app.api('/api/clear', async () => {
    removeOldWallpapers('');
    saveConfig({ imageFile: '', bgEnabled: false });
    await syncCdp(true);
    return getStatusPayload();
  }, 'POST');

  app.api('/api/image', async () => {
    const imgPath = getImagePath();
    if (!imgPath) {
      return new Response('No image', { contentType: 'text/plain', status: 404 });
    }
    return new Response(fs.readFileSync(imgPath), {
      contentType: getMime(imgPath),
      status: 200,
      headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
    });
  }, 'GET');

  return app.run();
}

async function main() {
  if (DUMP_MODE) {
    const data = scanTranscripts();
    console.log(`Latest: ${data.latestId || '(none)'}`);
    const turns = data.latestId ? data.conversations[data.latestId] : [];
    turns.forEach((t, i) => console.log(`[${i + 1}] ${t.turnText}`));
    return;
  }

  await startImageServer();

  const hasSidecarEnv =
    Boolean(process.env.ANTIGRAVITY_LS_ADDRESS) &&
    Boolean(process.env.ANTIGRAVITY_CSRF_TOKEN) &&
    Boolean(process.env.ANTIGRAVITY_SIDECAR_WEB_PORT);

  if (hasSidecarEnv) {
    await startSidecarUi();
  }

  await syncCdp(true);
  if (ONCE_MODE) {
    for (const s of sessions.values()) s.session.close();
    process.exit(0);
  }
  setInterval(() => {
    syncCdp(false).catch(() => {});
  }, POLL_MS);
}

main().catch((err) => {
  console.error('[lite-enhancer]', err);
  process.exit(1);
});
