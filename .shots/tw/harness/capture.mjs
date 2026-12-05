import crypto from 'crypto';
// Deterministic screenshot capture for the Kafka Visualizer WebView2 debug instance (CDP 127.0.0.1:9222).
// usage: node capture.mjs <outDir> [--variant textsize|customtheme] [--only <substring>]
//
// Shared-state policy: the Rust saved-cluster store (%APPDATA%\dev.kafkavisualizer.app\clusters.json) belongs to
// the user's OTHER instance too, so it is never written. list_clusters / snapshot are answered by an IPC wrapper
// (see INIT) only in this page. connect(id) and connect_demo pass through to the real backend.
// Settings, last-open topic and session config live in this page's own localStorage/sessionStorage and are cleaned up.
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';

const argv = process.argv.slice(2);
const OUT = argv[0];
if (!OUT || OUT.startsWith('--')) {
  console.error('usage: node capture.mjs <outDir> [--variant textsize|customtheme] [--only <substring>]');
  process.exit(2);
}
const flag = (f) => (argv.indexOf(f) >= 0 ? argv[argv.indexOf(f) + 1] : null);
const VARIANT = flag('--variant');
const ONLY = flag('--only');
const RECORD = argv.includes('--record');
if (VARIANT && !['textsize', 'customtheme'].includes(VARIANT)) throw new Error(`unknown variant ${VARIANT}`);

const CDP = 'http://127.0.0.1:9222';
const VIEW = { width: 1440, height: 900, dpr: 1 };
const NEUTRAL = { x: 1436, y: 896 }; // bottom-right margin, no control there
const SCHEMES = ['light', 'dark'];

// Stable selectors only (roles, names, visible text, aria-labels, tags). If one must carry a class, list it in STATES.md.
// Time-varying regions to hide (visibility:hidden keeps layout). Calibrated by a self-diff run; see STATES.md.
const MASKS = [
  // { id: 'example', sel: 'xpath=//...' },
];

// Injected only for capture: freeze transitions and hide caret. Identical for every run.
const CAPTURE_CSS = '*,*::before,*::after{transition:none!important;animation:none!important;caret-color:transparent!important}';

// Runs before app code on every load. Active only when sessionStorage.__cap_cfg exists.
// Wraps Tauri IPC so that list_clusters returns the fixture list (never the real store) and snapshot can be held.
const INIT = `(() => {
  let cfg = null;
  try { cfg = JSON.parse(sessionStorage.getItem('__cap_cfg') || 'null'); } catch (e) {}
  if (!cfg) return;
  const K = '__TAURI_INTERNALS__';
  const ti = window[K];
  if (!ti) return;
  // invoke is non-writable/non-configurable on Tauri's object, so replace the whole object with a shallow copy.
  const orig = ti.invoke.bind(ti);
  const w = Object.assign({}, ti, {
    invoke: (cmd, args, opts) => {
      if (cmd === 'list_clusters' && Array.isArray(cfg.clusters)) return Promise.resolve(cfg.clusters);
      if (cmd === 'snapshot' && cfg.hangSnapshot) return new Promise(() => {});
      return orig(cmd, args, opts);
    },
  });
  Object.defineProperty(window, K, { configurable: true, writable: true, value: w });
})();`;

// Fixture clusters (fake names/hosts). "unreachable" is NOT in the real store, so connect() gets the real
// backend error "unknown cluster" and the error path renders for real.
const CLUSTERS = [
  { id: 'fx-prod-eu', name: 'prod-eu-1', bootstrapServers: 'b1.example:9092,b2.example:9092', security: 'saslSsl', mechanism: 'scramSha512', username: 'svc-viewer' },
  { id: 'fx-staging', name: 'staging', bootstrapServers: 'staging.example:9092', security: 'plaintext' },
  { id: 'fx-unreachable', name: 'unreachable', bootstrapServers: 'localhost:1', security: 'plaintext' },
];
const FIXTURE_THEME = {
  id: 'custom-fixture',
  name: 'Fixture teal',
  light: { bg: '#f5f9f8', panel: '#ffffff', text: '#10201d', muted: '#5b6f6a', accent: '#0f7a6e', ok: '#1b8f5a', warn: '#b36b00', bad: '#c8323f' },
  dark: { bg: '#0c1715', panel: '#13221f', text: '#e2f1ee', muted: '#8aa39e', accent: '#4fd1bd', ok: '#3cc68a', warn: '#e0a03a', bad: '#ff7a84' },
};
const VARIANTS = {
  textsize: { fontSize: 18 },
  customtheme: { theme: 'custom-fixture', customThemes: [FIXTURE_THEME] },
};
// Partition used for the consumer-group dots/dividers state (verified in the probe, see report).
const GROUP_PART = { topic: 'orders', partition: 0 };

const demo = (p) => p.getByRole('button', { name: 'Open demo cluster' }).click();
const flowLoaded = async (p) => {
  await demo(p);
  await p.getByRole('heading', { name: 'orders', exact: true }).waitFor();
  await p.getByRole('heading', { name: 'payments', exact: true }).waitFor();
};
const messagesLoaded = async (p) => {
  await demo(p);
  await p.getByText(/^Showing /).first().waitFor();
};
const openSettings = async (p, group) => {
  await p.getByRole('button', { name: 'Settings', exact: true }).click();
  await p.getByRole('dialog', { name: 'Settings' }).waitFor();
  if (group) await p.getByRole('navigation', { name: 'Settings groups' }).getByRole('button', { name: group, exact: true }).click();
};
const emptyConnect = (p) => p.getByText('No saved clusters yet.').waitFor();

// settings: patch over the deterministic base. ls: extra localStorage keys. cfg: sessionStorage IPC config.
const STATES = [
  { name: 'connect-empty', variant: true, cfg: { clusters: [] }, go: emptyConnect },
  { name: 'connect-with-saved', cfg: { clusters: CLUSTERS }, go: (p) => p.getByRole('button', { name: 'Connect prod-eu-1' }).waitFor() },
  {
    name: 'connect-error',
    cfg: { clusters: CLUSTERS },
    go: async (p) => {
      await p.getByRole('button', { name: 'Connect unreachable' }).click();
      await p.getByRole('alert').filter({ hasText: 'unknown cluster' }).waitFor();
    },
  },
  { name: 'flow-loaded', variant: true, cfg: {}, go: flowLoaded },
  {
    name: 'flow-skeleton',
    cfg: { hangSnapshot: true },
    go: async (p) => {
      await demo(p);
      await p.getByRole('status').filter({ hasText: 'Loading cluster' }).waitFor();
    },
  },
  {
    name: 'flow-hover-topic',
    cfg: {},
    hover: true,
    go: async (p) => {
      await flowLoaded(p);
      await p.getByRole('heading', { name: 'orders', exact: true }).hover();
    },
  },
  { name: 'badge-flow', cfg: {}, go: flowLoaded }, // same config as flow-loaded (badge is on by default); kept as requested
  {
    name: 'clusterswitch-focused', // native <select> popup is not rendered in page screenshots, so this is focus state
    cfg: {},
    keepFocus: true,
    go: async (p) => {
      await flowLoaded(p);
      await p.getByLabel('Cluster', { exact: true }).focus();
    },
  },
  {
    name: 'messages-loaded',
    rememberLast: true,
    ls: { 'kv.last': JSON.stringify({ topic: 'orders', partition: 0 }) },
    cfg: {},
    go: messagesLoaded,
  },
  {
    name: 'messages-skeleton',
    rememberLast: true,
    ls: { 'kv.last': JSON.stringify({ topic: 'orders', partition: 0 }) },
    cfg: { hangSnapshot: true },
    go: async (p) => {
      await demo(p);
      await p.getByRole('status').filter({ hasText: 'Loading…' }).waitFor();
    },
  },
  {
    name: 'messages-selected',
    variant: true,
    rememberLast: true,
    ls: { 'kv.last': JSON.stringify({ topic: 'orders', partition: 0 }) },
    cfg: {},
    go: async (p) => {
      await messagesLoaded(p);
      await p.locator('section[aria-label="Messages"] li[tabindex="0"]').nth(5).click();
      await p.getByRole('heading', { name: /^Offset / }).waitFor();
    },
  },
  {
    name: 'messages-search',
    rememberLast: true,
    ls: { 'kv.last': JSON.stringify({ topic: 'orders', partition: 0 }) },
    cfg: {},
    go: async (p) => {
      await messagesLoaded(p);
      await p.getByLabel('Filter', { exact: true }).fill('PAID');
      await p.getByText('(filtered)', { exact: false }).waitFor();
    },
  },
  {
    name: 'messages-groups',
    rememberLast: true,
    ls: { 'kv.last': JSON.stringify({ topic: GROUP_PART.topic, partition: GROUP_PART.partition }) },
    cfg: {},
    go: messagesLoaded,
  },
  {
    name: 'messages-tail',
    rememberLast: true,
    ls: { 'kv.last': JSON.stringify({ topic: 'orders', partition: 0 }) },
    cfg: {},
    go: async (p) => {
      await messagesLoaded(p);
      await p.getByText('Live tail', { exact: true }).click();
      await p.waitForTimeout(2500); // two tail ticks at tailMs 1000
    },
  },
  { name: 'settings-appearance', variant: true, cfg: { clusters: [] }, go: (p) => openSettings(p, null) },
  {
    name: 'settings-custom-theme',
    cfg: { clusters: [] },
    go: async (p) => {
      await openSettings(p, null);
      await p.getByRole('button', { name: 'Create theme', exact: true }).click();
      await p.getByLabel('Theme name').waitFor();
    },
  },
  { name: 'settings-flow', cfg: { clusters: [] }, go: (p) => openSettings(p, 'Flow') },
  { name: 'settings-messages', cfg: { clusters: [] }, go: (p) => openSettings(p, 'Messages') },
  { name: 'settings-data-display', cfg: { clusters: [] }, go: (p) => openSettings(p, 'Data display') },
  { name: 'settings-connection', cfg: { clusters: [] }, go: (p) => openSettings(p, 'Connection') },
  { name: 'settings-advanced', cfg: { clusters: [] }, go: (p) => openSettings(p, 'Advanced') },
  { name: 'settings-about', cfg: { clusters: [] }, go: (p) => openSettings(p, 'About') },
];

let FIRST_DIMS;
const FIX = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\//,'')), 'fixtures');
const isTailReq = (pd) => { try { return JSON.parse(pd).limit === 50; } catch { return false; } };
const tailFixtures = () => (fs.existsSync(FIX) ? fs.readdirSync(FIX).filter((x) => x.startsWith('read_messages-')).sort().filter((x) => isTailReq(JSON.parse(fs.readFileSync(path.join(FIX, x), 'utf8')).req)) : []);
let TAIL_SERVED = false;
let CUR_CFG = null;
let CDP_SESSION = null;
async function seed(p, { settings, ls, cfg }) {
  CUR_CFG = cfg;
  TAIL_SERVED = false;
  await p.evaluate(
    ([s, l, c]) => {
      localStorage.clear();
      localStorage.setItem('kv.settings', JSON.stringify(s));
      for (const [k, v] of Object.entries(l)) localStorage.setItem(k, v);
      sessionStorage.clear();
      sessionStorage.setItem('__cap_cfg', JSON.stringify(c));
    },
    [settings, ls, cfg],
  );
  await p.reload({ waitUntil: 'load' });
  await p.waitForFunction(() => document.querySelector('#root')?.children.length > 0);
}

async function prepare(p, st) {
  await p.addStyleTag({ content: CAPTURE_CSS });
  if (!st.keepFocus) await p.evaluate(() => document.activeElement?.blur?.());
  if (!st.hover) await p.mouse.move(NEUTRAL.x, NEUTRAL.y);
  await p.evaluate(() => document.fonts.ready);
  await p.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  await p.waitForTimeout(400);
  const applied = {};
  for (const m of MASKS) {
    applied[m.id] = await p.locator(m.sel).evaluateAll((els) => {
      els.forEach((e) => (e.style.visibility = 'hidden'));
      return els.length;
    });
  }
  return applied;
}

const browser = await chromium.connectOverCDP(CDP);
const ctx = browser.contexts()[0];
const page = ctx.pages().find((pg) => pg.url().startsWith('http://localhost:1420')) ?? ctx.pages()[0];
page.setDefaultTimeout(20000);
const cdp = await ctx.newCDPSession(page);
CDP_SESSION = cdp;
let written = 0;
const failures = [];
try {
  page.on('response', async (resp) => {
    const m = /^http:\/\/ipc\.localhost\/(snapshot|read_messages)$/.exec(resp.url());
    if (!RECORD || !m || resp.request().method() !== 'POST') return; // replay-only unless --record
    const key = crypto.createHash('sha1').update(m[1] + '|' + (resp.request().postData() ?? '')).digest('hex').slice(0, 16);
    const fp = path.join(FIX, `${m[1]}-${key}.json`);
    if (fs.existsSync(fp)) return;
    // keep exactly one recorded 50-row (tail) page: it is replayed for every tail poll
    if (isTailReq(resp.request().postData() ?? '') && tailFixtures().length) return; // record only one tail page
    try {
      const body = await resp.body();
      fs.mkdirSync(FIX, { recursive: true });
      fs.writeFileSync(fp, JSON.stringify({ status: resp.status(), headers: await resp.allHeaders(), body: body.toString('base64'), req: resp.request().postData() }));
    } catch (e) {}
  });
  await page.route(/^http:\/\/ipc\.localhost\/(list_clusters|snapshot|read_messages)/, async (route) => {
    const cmd = new URL(route.request().url()).pathname.slice(1);
    const cfg = CUR_CFG || {};
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-expose-headers': '*' };
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 200, headers: cors });
    if (cmd === 'list_clusters' && Array.isArray(cfg.clusters))
      return route.fulfill({ status: 200, headers: { ...cors, 'content-type': 'application/json', 'tauri-response': 'ok' }, body: JSON.stringify(cfg.clusters) });
    if (cmd === 'snapshot' && cfg.hangSnapshot) return; // never answered -> skeleton holds
    // Demo backend data is wall-clock/random: record the first real response per (cmd, body) and replay it forever.
    const key = crypto.createHash('sha1').update(cmd + '|' + (route.request().postData() ?? '')).digest('hex').slice(0, 16);
    const fp = path.join(FIX, `${cmd}-${key}.json`);
    let use = fp;
    if (cmd === 'read_messages' && isTailReq(route.request().postData() ?? '')) {
      // live-tail polls ask for a wall-clock-dependent offset: serve the first recorded 50-row page so tail frames are deterministic
      const tails = tailFixtures();
      if (tails.length) use = path.join(FIX, tails[0]);
      // serve it once per page load, then empty pages: otherwise the number of 1s ticks inside the wait window leaks into the picture
      if (TAIL_SERVED) { const h = { ...JSON.parse(fs.readFileSync(use, 'utf8')).headers }; delete h['content-length'];
        return route.fulfill({ status: 200, headers: h, body: JSON.stringify({ rows: [] }) }); }
      TAIL_SERVED = true;
    }
    if (fs.existsSync(use)) {
      const f = JSON.parse(fs.readFileSync(use, 'utf8'));
      return route.fulfill({ status: f.status, headers: f.headers, body: Buffer.from(f.body, 'base64') });
    }
    return route.continue(); // not recorded yet; the response listener below saves it
  });
  fs.mkdirSync(OUT, { recursive: true });

  for (const st of STATES) {
    if (ONLY && !st.name.includes(ONLY)) continue;
    if (VARIANT && !st.variant) continue;
    for (const scheme of SCHEMES) {
      const settings = { ...base(scheme), ...(st.rememberLast ? { rememberLast: true } : {}), ...(VARIANT ? VARIANTS[VARIANT] : {}) };
      const name = `${st.name}${VARIANT ? `-${VARIANT}` : ''}-${scheme}`;
      try {
        await seed(page, { settings, ls: st.ls ?? {}, cfg: st.cfg });
        await st.go(page);
        const dims = await page.evaluate(() => ({ w: innerWidth, h: innerHeight, dpr: devicePixelRatio }));
        FIRST_DIMS ??= dims; if (JSON.stringify(dims) !== JSON.stringify(FIRST_DIMS)) throw new Error(`viewport changed ${JSON.stringify(dims)} vs ${JSON.stringify(FIRST_DIMS)}`);
        const applied = await prepare(page, st);
        const masked = Object.entries(applied).filter(([, n]) => n > 0).map(([k, n]) => `${k}=${n}`);
        await page.screenshot({ path: path.join(OUT, `${name}.png`), animations: 'disabled', caret: 'hide' });
        written++;
        console.log(`ok  ${name}.png${masked.length ? `  masked: ${masked.join(' ')}` : ''}`);
      } catch (e) {
        failures.push(`${name}: ${String(e.message).split('\n')[0]}`);
        console.log(`ERR ${name}: ${String(e.message).split('\n')[0]}`);
      }
    }
  }
} finally {
  // Cleanup in this page only: restore emulation, drop capture config and the keys the run touched, reload to a clean app.
  try {
    await cdp.send('Emulation.clearDeviceMetricsOverride');
    await page.evaluate(() => {
      for (const k of ['kv.settings', 'kv.last', 'kv.lastCluster']) localStorage.removeItem(k);
      sessionStorage.removeItem('__cap_cfg');
    });
    await page.reload({ waitUntil: 'load' });
  } catch (e) {
    console.log(`cleanup warning: ${e.message.split('\n')[0]}`);
  }
  await browser.close(); // disconnects only; the debug instance keeps running
}
console.log(`written ${written} png(s) to ${OUT}; failures: ${failures.length}`);
if (failures.length) {
  for (const f of failures) console.log(`  - ${f}`);
  process.exitCode = 1;
}

function base(scheme) {
  return { scheme, theme: 'classic', animations: false, pollSec: 0, fontSize: 14, readOnlyBadge: true, fpsOverlay: false, autoConnect: '', rememberLast: false };
}
