// Shared organizer core. Built into the extension and the userscript by scripts/build.mjs.
// `platform` provides storage: load(), save(config), getEnabled(), setEnabled(on),
// onExternalChange(cb), init({ setSyncStatus }), renderSyncInfo(body, helpers).

function createOrganizer(platform) {
  'use strict';

  // ---------------------------------------------------------------------------
  // Constants
  // ---------------------------------------------------------------------------

  const UNGROUPED = '_ungrouped';

  // Suffix -> environment. Checked against "<project>-<suffix>".
  const ENV_SUFFIXES = [
    ['production', 'production'], ['prod', 'production'],
    ['staging', 'staging'], ['stage', 'staging'], ['stg', 'staging'],
    ['uat', 'uat'], ['qa', 'qa'], ['test', 'test'],
    ['demo', 'demo'], ['preview', 'preview'],
    ['development', 'dev'], ['dev', 'dev'], ['sandbox', 'sandbox'],
  ];
  const ENV_ORDER = ['production', 'staging', 'uat', 'qa', 'test', 'demo', 'preview', 'dev', 'sandbox'];
  const ENV_LABEL = { production: 'PROD', staging: 'STAGING', uat: 'UAT', qa: 'QA', test: 'TEST', demo: 'DEMO', preview: 'PREVIEW', dev: 'DEV', sandbox: 'SANDBOX' };

  // ---------------------------------------------------------------------------
  // Config
  // ---------------------------------------------------------------------------

  function defaultConfig() {
    return {
      version: 1,
      updatedAt: 0,
      groups: [],          // [{ id, name, prefixes: [] }] in display order
      assignments: {},     // projectKey -> groupId (manual moves, beats prefix rules)
      order: {},           // groupId -> [projectKey] custom order
      expanded: {},        // projectKey -> true (show child environments; folded by default)
      collapsedGroups: {}, // groupId -> true
      bannerDismissed: false,
    };
  }

  function normalize(raw) {
    const c = Object.assign(defaultConfig(), raw && typeof raw === 'object' ? raw : {});
    c.groups = (Array.isArray(c.groups) ? c.groups : [])
      .filter((g) => g && g.id && typeof g.name === 'string')
      .map((g) => ({
        id: String(g.id),
        name: g.name,
        prefixes: (Array.isArray(g.prefixes) ? g.prefixes : [])
          .filter((p) => typeof p === 'string' && p.trim())
          .map((p) => p.trim().toLowerCase()),
      }));
    for (const k of ['assignments', 'order', 'expanded', 'collapsedGroups']) {
      if (!c[k] || typeof c[k] !== 'object' || Array.isArray(c[k])) c[k] = {};
    }
    c.updatedAt = Number(c.updatedAt) || 0;
    return c;
  }

  let config = normalize(null);
  let enabled = true;

  function save() {
    config.updatedAt = Date.now();
    platform.save(config);
  }

  function clone(o) { return JSON.parse(JSON.stringify(o)); }

  function newGroup(name, prefixes = []) {
    return { id: 'g' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), name, prefixes };
  }

  function matchesPrefix(key, prefix) {
    return key.startsWith(prefix) || key === prefix.replace(/-+$/, '');
  }

  function groupByRules(key, cfg = config) {
    let best = UNGROUPED;
    let bestLen = -1;
    for (const g of cfg.groups) {
      for (const p of g.prefixes) {
        if (p.length > bestLen && matchesPrefix(key, p)) { best = g.id; bestLen = p.length; }
      }
    }
    return best;
  }

  function groupFor(key, cfg = config) {
    const a = cfg.assignments[key];
    if (a === UNGROUPED || (a && cfg.groups.some((g) => g.id === a))) return a;
    return groupByRules(key, cfg);
  }

  // ---------------------------------------------------------------------------
  // Reading Hatchbox's DOM
  // ---------------------------------------------------------------------------

  // A name suffix ("-staging") decides the environment. Without one, env is null and
  // the caller falls back to the cluster's environment.
  function parseName(name) {
    const lower = name.toLowerCase();
    for (const [suffix, env] of ENV_SUFFIXES) {
      if (lower.endsWith('-' + suffix) && lower.length > suffix.length + 1) {
        return { project: name.slice(0, -(suffix.length + 1)), env };
      }
    }
    return { project: name, env: null };
  }

  // Maps Hatchbox's cluster environment label ("production", "Staging", "qa") to an env id.
  function normalizeEnv(label) {
    const v = (label || '').trim().toLowerCase();
    if (!v) return null;
    const hit = ENV_SUFFIXES.find(([suffix]) => suffix === v);
    return hit ? hit[1] : v;
  }

  function envRank(env) {
    const i = ENV_ORDER.indexOf(env);
    return i < 0 ? ENV_ORDER.length : i;
  }

  function nameLink(row) {
    return row.querySelector('a.font-semibold[href^="/apps/"]') ||
      [...row.querySelectorAll('a[href^="/apps/"]')].find((a) => a.textContent.trim());
  }

  function infoBlock(row) {
    return row.querySelector(':scope > div.flex-1') || nameLink(row)?.closest(':scope > *');
  }

  function rowStatus(row) {
    const info = infoBlock(row);
    const line = info?.querySelector('.flex-col > :last-child') || info;
    const text = line?.textContent || '';
    const dot = line?.querySelector('.rounded-full');
    if (/fail|error/i.test(text) || (dot && /bg-red-/.test(dot.className))) return 'failed';
    if (/deploying|building|queued|in progress|running/i.test(text) || (dot && /bg-(blue|yellow|amber)-/.test(dot.className))) return 'deploying';
    return 'ok';
  }

  function collectProjects(rows) {
    const projects = new Map();
    rows.forEach((row, i) => {
      const link = nameLink(row);
      if (!link) return;
      const name = link.textContent.trim();
      const parsed = parseName(name);
      const project = parsed.project;
      const env = parsed.env || normalizeEnv(envPillOf(row)?.textContent) || 'production';
      const key = project.toLowerCase();
      if (!projects.has(key)) projects.set(key, { key, label: project, apps: [], firstIndex: i });
      projects.get(key).apps.push({ row, name, env, href: link.getAttribute('href'), status: rowStatus(row) });
    });
    for (const p of projects.values()) {
      p.apps.sort((a, b) => envRank(a.env) - envRank(b.env));
      // The top row is production when there is one, otherwise the first other
      // environment (e.g. a staging-only project). Everything else folds under it.
      p.parent = p.apps[0];
      p.children = p.apps.slice(1);
    }
    return projects;
  }

  function findList() {
    const direct = document.querySelector('main section .divide-y');
    if (direct && direct.querySelector('a[href^="/apps/"]')) return direct;
    const link = document.querySelector('main a.font-semibold[href^="/apps/"]');
    return link ? link.closest('.divide-y') : null;
  }

  // ---------------------------------------------------------------------------
  // Small DOM helpers
  // ---------------------------------------------------------------------------

  function el(tag, attrs = {}, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'class') e.className = v;
      else if (k === 'text') e.textContent = v;
      else if (k === 'html') e.innerHTML = v; // static icon markup only
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else e.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat()) {
      if (kid == null || kid === false) continue;
      e.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    }
    return e;
  }

  const ICON = {
    grip: '<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><circle cx="5.5" cy="3.5" r="1.25"/><circle cx="10.5" cy="3.5" r="1.25"/><circle cx="5.5" cy="8" r="1.25"/><circle cx="10.5" cy="8" r="1.25"/><circle cx="5.5" cy="12.5" r="1.25"/><circle cx="10.5" cy="12.5" r="1.25"/></svg>',
    chevron: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6l4 4 4-4"/></svg>',
    more: '<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><circle cx="3.5" cy="8" r="1.4"/><circle cx="8" cy="8" r="1.4"/><circle cx="12.5" cy="8" r="1.4"/></svg>',
    gear: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.594 3.94c.09-.542.56-.94 1.11-.94h2.593c.55 0 1.02.398 1.11.94l.213 1.281c.063.374.313.686.645.87.074.04.147.083.22.127.325.196.72.257 1.075.124l1.217-.456a1.125 1.125 0 0 1 1.37.49l1.296 2.247a1.125 1.125 0 0 1-.26 1.431l-1.003.827c-.293.241-.438.613-.43.992a7.723 7.723 0 0 1 0 .255c-.008.378.137.75.43.991l1.004.827c.424.35.534.955.26 1.43l-1.298 2.247a1.125 1.125 0 0 1-1.369.491l-1.217-.456c-.355-.133-.75-.072-1.076.124a6.47 6.47 0 0 1-.22.128c-.331.183-.581.495-.644.869l-.213 1.281c-.09.543-.56.94-1.11.94h-2.594c-.55 0-1.019-.398-1.11-.94l-.213-1.281c-.062-.374-.312-.686-.644-.87a6.52 6.52 0 0 1-.22-.127c-.325-.196-.72-.257-1.076-.124l-1.217.456a1.125 1.125 0 0 1-1.369-.49l-1.297-2.247a1.125 1.125 0 0 1 .26-1.431l1.004-.827c.292-.24.437-.613.43-.991a6.932 6.932 0 0 1 0-.255c.007-.38-.138-.751-.43-.992l-1.004-.827a1.125 1.125 0 0 1-.26-1.43l1.297-2.247a1.125 1.125 0 0 1 1.37-.491l1.216.456c.356.133.751.072 1.076-.124.072-.044.146-.086.22-.128.332-.183.582-.495.644-.869l.214-1.28Z"/><path d="M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z"/></svg>',
    folder: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" aria-hidden="true"><path d="M2.75 5.75a1.5 1.5 0 0 1 1.5-1.5h3.6l1.7 1.75h6.2a1.5 1.5 0 0 1 1.5 1.5v7.25a1.5 1.5 0 0 1-1.5 1.5H4.25a1.5 1.5 0 0 1-1.5-1.5z"/></svg>',
    cloud: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5.5 15.5h8.75a3.25 3.25 0 0 0 .4-6.48A4.75 4.75 0 0 0 5.4 8.1 3.75 3.75 0 0 0 5.5 15.5z"/></svg>',
    collapse: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 8l4-4 4 4M6 12l4 4 4-4"/></svg>',
    expand: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 4l4 4 4-4M6 16l4-4 4 4"/></svg>',
  };

  function icon(name, cls = '') {
    return el('span', { class: 'hbo-icon ' + cls, html: ICON[name] });
  }

  function timeAgo(ts) {
    if (!ts) return 'never';
    const s = Math.round((Date.now() - ts) / 1000);
    if (s < 45) return 'just now';
    const m = Math.round(s / 60);
    if (m < 60) return m + ' min ago';
    const h = Math.round(m / 60);
    if (h < 24) return h + ' h ago';
    return new Date(ts).toLocaleDateString();
  }

  // ---------------------------------------------------------------------------
  // Styles
  // ---------------------------------------------------------------------------

  const CSS = `
.hbo-theme {
  --hbo-border: var(--divider-color, #e4e4e7);
  --hbo-text: var(--base-text, #18181b);
  --hbo-muted: #71717a;
  --hbo-subtle: #fafafa;
  --hbo-tint: rgba(24, 24, 27, .022);
  --hbo-hover: #f4f4f5;
  --hbo-pop: #ffffff;
  --hbo-shadow: 0 12px 32px rgba(0, 0, 0, .14), 0 2px 6px rgba(0, 0, 0, .06);
  --hbo-ring: #2563eb;
  --hbo-red: #dc2626;
  --hbo-blue: #2563eb;
  --hbo-green: #16a34a;
  --hbo-amber: #b45309;
  --hbo-purple: #7c3aed;
}
html.dark .hbo-theme {
  /* Hatchbox's --base-text stays dark in dark mode, so don't inherit it here. */
  --hbo-text: #fafafa;
  --hbo-muted: #a1a1aa;
  --hbo-subtle: #131316;
  --hbo-tint: rgba(255, 255, 255, .025);
  --hbo-hover: #27272a;
  --hbo-pop: #18181b;
  --hbo-shadow: 0 12px 32px rgba(0, 0, 0, .55);
  --hbo-ring: #60a5fa;
  --hbo-red: #f87171;
  --hbo-blue: #60a5fa;
  --hbo-green: #4ade80;
  --hbo-amber: #fbbf24;
  --hbo-purple: #c4b5fd;
}
.hbo-icon { display: inline-flex; width: 16px; height: 16px; flex: none; }
.hbo-icon svg { width: 100%; height: 100%; }

/* Toolbar controls */
.hbo-controls { display: flex; align-items: center; gap: 6px; }
.hbo-btn {
  display: inline-flex; align-items: center; gap: 6px; height: 40px; padding: 0 12px;
  border: 1px solid var(--hbo-border); border-radius: 8px; background: transparent;
  color: var(--hbo-text); font: inherit; font-size: 13px; font-weight: 500; cursor: pointer; white-space: nowrap;
}
.hbo-btn:hover { background: var(--hbo-hover); }
.hbo-btn:focus-visible, .hbo-ibtn:focus-visible, .hbo-envtoggle:focus-visible { outline: 2px solid var(--hbo-ring); outline-offset: 1px; }
.hbo-btn.is-primary { background: var(--hbo-text); color: var(--hbo-pop); border-color: var(--hbo-text); }
.hbo-btn.is-primary:hover { opacity: .9; }
.hbo-btn.is-ghost { border-color: transparent; color: var(--hbo-muted); }
.hbo-btn.is-ghost:hover { color: var(--hbo-text); }
.hbo-btn.is-danger { color: var(--hbo-red); }
.hbo-dialog .hbo-btn, .hbo-banner .hbo-btn { height: 34px; }
.hbo-btn.is-sm { height: 30px; padding: 0 8px; font-size: 12px; }
.hbo-btn[disabled] { opacity: .5; cursor: default; }
.hbo-sync { position: relative; width: 40px; padding: 0; justify-content: center; color: var(--hbo-muted); }
.hbo-iconbtn { width: 40px; padding: 0; justify-content: center; }
.hbo-iconbtn .hbo-icon { width: 18px; height: 18px; }
.hbo-sync::after { content: ''; position: absolute; right: 6px; bottom: 6px; width: 7px; height: 7px; border-radius: 50%; background: transparent; box-shadow: 0 0 0 2px var(--hbo-pop); }
.hbo-sync[data-state="off"]::after { display: none; }
.hbo-sync[data-state="ok"]::after { background: var(--hbo-green); }
.hbo-sync[data-state="pending"]::after, .hbo-sync[data-state="syncing"]::after { background: var(--hbo-blue); animation: hbo-pulse 1s ease-in-out infinite; }
.hbo-sync[data-state="error"]::after { background: var(--hbo-red); }
.hbo-sync[data-state="error"] { color: var(--hbo-red); }
@keyframes hbo-pulse { 50% { opacity: .35; } }

/* List */
.hbo-root { color: var(--hbo-text); }
.hbo-group + .hbo-group, .hbo-banner + .hbo-group { border-top: 1px solid var(--hbo-border); }
.hbo-ghead {
  display: flex; align-items: center; gap: 8px; min-height: 40px; padding: 6px 12px 6px 10px;
  background: var(--hbo-subtle); border-bottom: 1px solid var(--hbo-border); cursor: pointer; user-select: none;
}
.hbo-group.is-collapsed .hbo-ghead { border-bottom: 0; }
.hbo-group.is-collapsed .hbo-gbody { display: none; }
.hbo-gname { font-size: 12px; font-weight: 600; letter-spacing: .05em; text-transform: uppercase; color: var(--hbo-text); }
.hbo-gcount { font-size: 12px; color: var(--hbo-muted); }
.hbo-spacer { flex: 1; }
.hbo-health { display: inline-flex; align-items: center; gap: 12px; font-size: 12px; color: var(--hbo-muted); }
.hbo-health span { display: inline-flex; align-items: center; gap: 6px; }
.hbo-health .is-failed { color: var(--hbo-red); }
.hbo-health .is-deploying { color: var(--hbo-blue); }
.hbo-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--hbo-green); flex: none; }
.hbo-dot.is-failed { background: var(--hbo-red); }
.hbo-dot.is-deploying { background: var(--hbo-blue); animation: hbo-pulse 1.2s ease-in-out infinite; }

.hbo-ibtn {
  display: inline-flex; align-items: center; justify-content: center; width: 24px; height: 24px; padding: 0;
  border: 0; border-radius: 6px; background: transparent; color: var(--hbo-muted); cursor: pointer; flex: none;
}
.hbo-ibtn:hover { background: var(--hbo-hover); color: var(--hbo-text); }
.hbo-ibtn .hbo-icon { width: 14px; height: 14px; }
.hbo-more .hbo-icon { width: 16px; height: 16px; }
.hbo-grip { cursor: grab; opacity: .55; }
.hbo-grip:hover { opacity: 1; }
.hbo-grip:active { cursor: grabbing; }
.hbo-chev .hbo-icon { transition: transform .15s ease; }
.is-collapsed > .hbo-ghead .hbo-chev .hbo-icon, .hbo-row.is-collapsed .hbo-chev .hbo-icon { transform: rotate(-90deg); }

.hbo-project + .hbo-project, .hbo-children > .hbo-row { border-top: 1px solid var(--hbo-border); }
.hbo-row > form[action$="/favorite"] { display: none !important; }
.hbo-same-env .hbo-row > span.rounded-full:has(.rounded-sm) { display: none; }
.hbo-lead { display: inline-flex; align-items: center; gap: 2px; width: 50px; flex: none; margin-left: -8px; }
.hbo-tree { justify-content: flex-end; color: var(--hbo-muted); opacity: .6; font-family: ui-monospace, monospace; font-size: 13px; padding-right: 4px; }
.hbo-children > .hbo-row { background: var(--hbo-tint); padding-left: calc(1rem + 30px) !important; padding-top: .55rem !important; padding-bottom: .55rem !important; }
.hbo-children > .hbo-row img.size-7 { width: 1.25rem; height: 1.25rem; margin: .2rem; }
.hbo-tags { display: inline-flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.hbo-env { font-size: 10px; font-weight: 700; letter-spacing: .04em; padding: 2px 6px; border-radius: 4px; line-height: 1.2; color: var(--hbo-purple); background: color-mix(in srgb, var(--hbo-purple) 13%, transparent); }
.hbo-env[data-env="production"] { color: var(--hbo-blue); background: color-mix(in srgb, var(--hbo-blue) 13%, transparent); }
.hbo-env[data-env="staging"] { color: var(--hbo-amber); background: color-mix(in srgb, var(--hbo-amber) 15%, transparent); }
.hbo-envtoggle {
  display: inline-flex; align-items: center; gap: 5px; padding: 1px 7px; border: 1px solid transparent; border-radius: 6px;
  background: transparent; color: var(--hbo-muted); font: inherit; font-size: 12px; line-height: 1.4; cursor: pointer; white-space: nowrap;
}
.hbo-envtoggle:hover { color: var(--hbo-text); border-color: var(--hbo-border); }
.hbo-empty { padding: 14px 16px 14px 52px; font-size: 13px; color: var(--hbo-muted); }

.hbo-banner { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; margin: 12px; padding: 14px 16px; border: 1px dashed var(--hbo-border); border-radius: 10px; }
.hbo-banner-text { flex: 1 1 280px; font-size: 13px; color: var(--hbo-muted); }
.hbo-banner-text strong { display: block; color: var(--hbo-text); font-size: 14px; margin-bottom: 2px; }

/* Drag and drop */
.hbo-project.is-dragging, .hbo-group.is-dragging { opacity: .4; }
.hbo-dropline { height: 0; position: relative; }
.hbo-dropline::before { content: ''; position: absolute; left: 12px; right: 12px; top: -1px; height: 2px; border-radius: 2px; background: var(--hbo-ring); z-index: 2; }
.hbo-group.is-drop-target > .hbo-ghead { box-shadow: inset 0 0 0 2px var(--hbo-ring); }

/* Popover menu */
.hbo-menu {
  position: fixed; z-index: 1000; min-width: 220px; max-width: 300px; max-height: 70vh; overflow: auto; padding: 4px;
  background: var(--hbo-pop); color: var(--hbo-text); border: 1px solid var(--hbo-border); border-radius: 10px; box-shadow: var(--hbo-shadow); font-size: 13px;
}
.hbo-menu-label { padding: 6px 10px 4px; font-size: 11px; font-weight: 600; letter-spacing: .05em; text-transform: uppercase; color: var(--hbo-muted); }
.hbo-menu-item { display: flex; align-items: center; gap: 8px; width: 100%; padding: 7px 10px; border: 0; border-radius: 6px; background: transparent; color: inherit; font: inherit; text-align: left; cursor: pointer; }
.hbo-menu-item:hover, .hbo-menu-item:focus-visible { background: var(--hbo-hover); outline: none; }
.hbo-menu-item.is-danger { color: var(--hbo-red); }
.hbo-menu-check { width: 14px; flex: none; text-align: center; }
.hbo-menu-sep { height: 1px; margin: 4px 0; background: var(--hbo-border); }

/* Dialog */
.hbo-dialog {
  position: fixed; inset: 0; margin: auto; height: fit-content;
  width: min(640px, calc(100vw - 32px)); max-height: min(760px, calc(100vh - 48px)); padding: 0;
  border: 1px solid var(--hbo-border); border-radius: 12px; background: var(--hbo-pop); color: var(--hbo-text); box-shadow: var(--hbo-shadow);
}
.hbo-dialog[open] { display: flex; flex-direction: column; }
.hbo-dialog::backdrop { background: rgba(0, 0, 0, .4); }
.hbo-dhead { display: flex; align-items: center; gap: 4px; padding: 10px 12px 0 16px; border-bottom: 1px solid var(--hbo-border); }
.hbo-dtitle { font-size: 15px; font-weight: 700; margin-right: 12px; }
.hbo-tab { padding: 10px 10px 11px; border: 0; border-bottom: 2px solid transparent; background: none; color: var(--hbo-muted); font: inherit; font-size: 13px; font-weight: 500; cursor: pointer; margin-bottom: -1px; }
.hbo-tab:hover { color: var(--hbo-text); }
.hbo-tab.is-active { color: var(--hbo-text); border-bottom-color: var(--hbo-text); }
.hbo-dclose { margin-left: auto; margin-bottom: 6px; }
.hbo-dbody { padding: 14px 16px; overflow: auto; flex: 1; }
.hbo-dfoot { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; padding: 12px 16px; border-top: 1px solid var(--hbo-border); }
.hbo-help { font-size: 13px; color: var(--hbo-muted); margin: 0 0 12px; line-height: 1.5; }
.hbo-help code, .hbo-gcard code { font-size: 12px; }
.hbo-help a { color: var(--hbo-blue); }
.hbo-gcard { display: grid; gap: 8px; padding: 12px; margin-bottom: 10px; border: 1px solid var(--hbo-border); border-radius: 10px; }
.hbo-gcard-top { display: flex; align-items: center; gap: 4px; }
.hbo-input {
  height: 32px; padding: 0 10px; border: 1px solid var(--hbo-border); border-radius: 7px; background: transparent;
  color: var(--hbo-text); font: inherit; font-size: 13px; min-width: 0;
}
.hbo-input:focus { outline: 2px solid var(--hbo-ring); outline-offset: -1px; border-color: transparent; }
.hbo-gcard-top .hbo-input { flex: 1; font-weight: 600; }
.hbo-prefixes { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; font-size: 12.5px; color: var(--hbo-muted); }
.hbo-prefix { display: inline-flex; align-items: center; gap: 2px; padding: 0 2px 0 8px; height: 26px; border: 1px solid var(--hbo-border); border-radius: 6px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; color: var(--hbo-text); }
.hbo-prefix .hbo-ibtn { width: 20px; height: 20px; font-size: 14px; }
.hbo-prefix-input { width: 130px; height: 26px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; border-style: dashed; }
.hbo-match { font-size: 12px; color: var(--hbo-muted); }
.hbo-match b { color: var(--hbo-text); font-weight: 600; }
.hbo-note { font-size: 12.5px; color: var(--hbo-muted); line-height: 1.5; margin: 12px 0 0; }
.hbo-note b { color: var(--hbo-text); font-weight: 600; }
.hbo-field { display: grid; gap: 6px; margin-bottom: 12px; font-size: 13px; font-weight: 500; }
.hbo-row-actions { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.hbo-status { display: flex; align-items: center; gap: 8px; padding: 10px 12px; border: 1px solid var(--hbo-border); border-radius: 8px; font-size: 13px; margin-bottom: 12px; }
.hbo-status.is-error { color: var(--hbo-red); border-color: color-mix(in srgb, var(--hbo-red) 40%, var(--hbo-border)); }
.hbo-ol { margin: 0 0 14px; padding-left: 20px; font-size: 13px; color: var(--hbo-muted); line-height: 1.6; }
.hbo-ol b { color: var(--hbo-text); }
`;

  function injectStyle() {
    if (document.getElementById('hbo-style')) return;
    document.head.append(el('style', { id: 'hbo-style', text: CSS }));
  }

  // ---------------------------------------------------------------------------
  // State
  // ---------------------------------------------------------------------------

  const S = {
    list: null,       // Hatchbox's original list element
    rows: [],         // Hatchbox's row elements, in original order
    root: null,       // our organized list container
    controls: null,   // our toolbar controls
    projects: new Map(),
    active: false,
  };

  // ---------------------------------------------------------------------------
  // Rendering
  // ---------------------------------------------------------------------------

  // The environment pill is a plain <span> pill (the cluster pill is a link) holding a color swatch.
  function envPillOf(row) {
    return [...row.querySelectorAll(':scope > span.rounded-full')].find((n) => n.querySelector('.rounded-sm')) || null;
  }

  function cleanRow(row) {
    row.querySelectorAll('.hbo-inj').forEach((n) => n.remove());
    row.classList.remove('hbo-row', 'hbo-parent', 'hbo-child', 'is-collapsed');
  }

  function sortProjects(gid, list) {
    const order = config.order[gid] || [];
    const idx = (k) => { const i = order.indexOf(k); return i < 0 ? Infinity : i; };
    return list.sort((a, b) => (idx(a.key) - idx(b.key)) || (a.firstIndex - b.firstIndex));
  }

  function bucketize() {
    const buckets = new Map(config.groups.map((g) => [g.id, []]));
    buckets.set(UNGROUPED, []);
    for (const p of S.projects.values()) buckets.get(groupFor(p.key)).push(p);
    for (const [gid, list] of buckets) sortProjects(gid, list);
    return buckets;
  }

  function orderedKeys(gid) {
    return (bucketize().get(gid) || []).map((p) => p.key);
  }

  function render() {
    if (!S.active) return;
    closeMenu();
    S.rows.forEach(cleanRow);
    S.projects = collectProjects(S.rows);
    const buckets = bucketize();
    const root = S.root;
    root.replaceChildren();

    // Hatchbox's per-app environment pill ("production") says nothing when every app
    // has the same value, so hide it in that case. Mixed values stay visible.
    const envLabels = new Set(S.rows.map(envPillOf).filter(Boolean).map((n) => n.textContent.trim()));
    root.classList.toggle('hbo-same-env', envLabels.size === 1);

    const hasGroups = config.groups.length > 0;
    if (!hasGroups && !config.bannerDismissed) root.append(renderBanner());

    const all = [...config.groups, { id: UNGROUPED, name: 'Ungrouped', prefixes: [] }];
    for (const g of all) {
      const projects = buckets.get(g.id);
      if (g.id === UNGROUPED && hasGroups && !projects.length) continue;
      root.append(renderGroup(g, projects, hasGroups));
    }
    updateControls();
  }

  function renderBanner() {
    return el('div', { class: 'hbo-banner' },
      el('div', { class: 'hbo-banner-text' },
        el('strong', { text: 'Organize your apps into groups' }),
        'Staging and other environments are folded under their production app (click ▸ to unfold). Create groups yourself, or get suggestions based on shared name prefixes.'),
      el('button', { type: 'button', class: 'hbo-btn', onclick: () => openSettings('groups', { suggest: true }) }, 'Suggest groups'),
      el('button', { type: 'button', class: 'hbo-btn is-primary', onclick: () => openSettings('groups', { add: true }) }, 'Create group'),
      el('button', { type: 'button', class: 'hbo-btn is-ghost', onclick: () => { config.bannerDismissed = true; save(); render(); } }, 'Dismiss'));
  }

  function healthSummary(projects) {
    let failed = 0;
    let deploying = 0;
    for (const p of projects) for (const a of p.apps) {
      if (a.status === 'failed') failed++;
      else if (a.status === 'deploying') deploying++;
    }
    const out = el('span', { class: 'hbo-health' });
    if (failed) out.append(el('span', { class: 'is-failed' }, el('span', { class: 'hbo-dot is-failed' }), `${failed} failing`));
    if (deploying) out.append(el('span', { class: 'is-deploying' }, el('span', { class: 'hbo-dot is-deploying' }), `${deploying} deploying`));
    if (!failed && !deploying && projects.length) out.append(el('span', {}, el('span', { class: 'hbo-dot' }), 'all healthy'));
    return out;
  }

  function renderGroup(g, projects, showHeader) {
    const isU = g.id === UNGROUPED;
    const collapsed = showHeader && !!config.collapsedGroups[g.id];
    const wrap = el('div', { class: 'hbo-group' + (collapsed ? ' is-collapsed' : ''), 'data-gid': g.id });

    if (showHeader) {
      const head = el('div', {
        class: 'hbo-ghead',
        onclick: (e) => {
          if (e.target.closest('button, a')) return;
          toggleGroup(g.id);
        },
      },
      isU ? el('span', { style: 'width:24px;flex:none' })
        : el('button', { type: 'button', class: 'hbo-ibtn hbo-grip', title: 'Drag to reorder groups', 'aria-label': 'Drag to reorder group ' + g.name, 'data-drag': 'group' }, icon('grip')),
      el('button', { type: 'button', class: 'hbo-ibtn hbo-chev', 'aria-expanded': String(!collapsed), 'aria-label': (collapsed ? 'Expand ' : 'Collapse ') + g.name, onclick: () => toggleGroup(g.id) }, icon('chevron')),
      el('span', { class: 'hbo-gname', text: g.name }),
      el('span', { class: 'hbo-gcount', text: `· ${projects.length} project${projects.length === 1 ? '' : 's'}` }),
      el('span', { class: 'hbo-spacer' }),
      healthSummary(projects),
      isU ? el('span', { style: 'width:24px;flex:none' })
        : el('button', { type: 'button', class: 'hbo-ibtn hbo-more', 'aria-label': 'Group options for ' + g.name, onclick: (e) => groupMenu(e.currentTarget, g) }, icon('more')));
      wrap.append(head);
    }

    const body = el('div', { class: 'hbo-gbody' });
    if (!projects.length) {
      body.append(el('div', {
        class: 'hbo-empty',
        text: g.prefixes.length
          ? `No apps match ${g.prefixes.map((p) => p + '*').join(', ')} yet. Drag a project here, or move one with its ⋯ menu.`
          : 'Drag a project here, or move one with its ⋯ menu.',
      }));
    }
    for (const p of projects) body.append(renderProject(p));
    wrap.append(body);
    return wrap;
  }

  function envPill(env) {
    return el('span', { class: 'hbo-env', 'data-env': env, text: ENV_LABEL[env] || env.toUpperCase() });
  }

  function insertTags(row, tags) {
    const info = infoBlock(row);
    if (info && info.parentElement === row) info.after(tags);
    else row.append(tags);
  }

  function renderProject(p) {
    const collapsed = p.children.length > 0 && !config.expanded[p.key];
    const block = el('div', { class: 'hbo-project', 'data-key': p.key });

    const parentRow = p.parent.row;
    parentRow.classList.add('hbo-row', 'hbo-parent');
    parentRow.classList.toggle('is-collapsed', collapsed);

    parentRow.prepend(el('span', { class: 'hbo-inj hbo-lead' },
      el('button', { type: 'button', class: 'hbo-ibtn hbo-grip', title: 'Drag to reorder', 'aria-label': 'Drag to reorder ' + p.label, 'data-drag': 'project' }, icon('grip')),
      p.children.length
        ? el('button', {
          type: 'button', class: 'hbo-ibtn hbo-chev', 'aria-expanded': String(!collapsed),
          'aria-label': (collapsed ? 'Show' : 'Hide') + ' other environments of ' + p.label,
          onclick: () => toggleProject(p.key),
        }, icon('chevron'))
        : el('span', { style: 'width:24px;flex:none' })));

    if (collapsed) {
      // A compact "+ staging" toggle next to the name. A failing environment gets a red dot in place of the "+".
      const names = p.children.map((c) => (ENV_LABEL[c.env] || c.env).toLowerCase());
      const parts = [];
      p.children.forEach((c, i) => {
        if (i) parts.push(', ');
        if (c.status === 'failed') parts.push(el('span', { class: 'hbo-dot is-failed', 'aria-hidden': 'true' }));
        else if (i === 0) parts.push('+ ');
        parts.push(names[i]);
      });
      const failing = p.children.filter((c) => c.status === 'failed').map((c) => c.name);
      const title = (failing.length ? `Last deploy failed: ${failing.join(', ')}\n` : '') + 'Click to show';
      const toggle = el('button', {
        type: 'button', class: 'hbo-inj hbo-envtoggle', title,
        'aria-label': `Show ${names.join(', ')} for ${p.label}` + (failing.length ? ` (failing: ${failing.join(', ')})` : ''),
        onclick: () => toggleProject(p.key),
      }, parts);
      (nameLink(parentRow)?.parentElement || parentRow).append(toggle);
    }

    // Non-production apps always show their environment, even with nothing folded under them.
    if (p.parent.env !== 'production') insertTags(parentRow, el('span', { class: 'hbo-inj hbo-tags' }, envPill(p.parent.env)));

    parentRow.append(el('button', {
      type: 'button', class: 'hbo-inj hbo-ibtn hbo-more', 'aria-label': 'Options for ' + p.label,
      onclick: (e) => projectMenu(e.currentTarget, p),
    }, icon('more')));
    block.append(parentRow);

    if (p.children.length) {
      const kids = el('div', { class: 'hbo-children' });
      if (collapsed) kids.style.display = 'none';
      p.children.forEach((c, i) => {
        c.row.classList.add('hbo-row', 'hbo-child');
        c.row.prepend(el('span', { class: 'hbo-inj hbo-lead hbo-tree', 'aria-hidden': 'true', text: i === p.children.length - 1 ? '└' : '├' }));
        insertTags(c.row, el('span', { class: 'hbo-inj hbo-tags' }, envPill(c.env)));
        kids.append(c.row);
      });
      block.append(kids);
    }
    return block;
  }

  // ---------------------------------------------------------------------------
  // Mutations
  // ---------------------------------------------------------------------------

  function toggleProject(key) {
    if (config.expanded[key]) delete config.expanded[key];
    else config.expanded[key] = true;
    save();
    render();
  }

  function toggleGroup(gid) {
    if (config.collapsedGroups[gid]) delete config.collapsedGroups[gid];
    else config.collapsedGroups[gid] = true;
    save();
    render();
  }

  function placeProject(key, gid, beforeKey = null) {
    const list = orderedKeys(gid).filter((k) => k !== key);
    const at = beforeKey ? list.indexOf(beforeKey) : -1;
    if (at < 0) list.push(key); else list.splice(at, 0, key);

    if (groupByRules(key) === gid) delete config.assignments[key];
    else config.assignments[key] = gid;

    for (const id of Object.keys(config.order)) {
      if (id !== gid) config.order[id] = config.order[id].filter((k) => k !== key);
    }
    config.order[gid] = list;
    save();
    render();
  }

  function deleteGroupFrom(cfg, gid) {
    cfg.groups = cfg.groups.filter((g) => g.id !== gid);
    for (const [k, v] of Object.entries(cfg.assignments)) if (v === gid) delete cfg.assignments[k];
    delete cfg.order[gid];
    delete cfg.collapsedGroups[gid];
  }

  function promptNewGroup() {
    const name = (window.prompt('New group name') || '').trim();
    if (!name) return null;
    const g = newGroup(name);
    config.groups.push(g);
    return g;
  }

  // ---------------------------------------------------------------------------
  // Popover menus
  // ---------------------------------------------------------------------------

  let menuEl = null;

  function closeMenu() {
    if (!menuEl) return;
    menuEl.remove();
    menuEl = null;
    document.removeEventListener('pointerdown', onMenuOutside, true);
    document.removeEventListener('keydown', onMenuKey, true);
    window.removeEventListener('scroll', closeMenu, true);
    window.removeEventListener('resize', closeMenu);
  }

  function onMenuOutside(e) { if (menuEl && !menuEl.contains(e.target)) closeMenu(); }
  function onMenuKey(e) { if (e.key === 'Escape') { e.stopPropagation(); closeMenu(); } }

  function openMenu(anchor, items) {
    closeMenu();
    menuEl = el('div', { class: 'hbo-theme hbo-menu', role: 'menu' });
    for (const it of items) {
      if (it === 'sep') menuEl.append(el('div', { class: 'hbo-menu-sep', role: 'separator' }));
      else if (it.label && it.header) menuEl.append(el('div', { class: 'hbo-menu-label', text: it.label }));
      else {
        menuEl.append(el('button', {
          type: 'button', role: 'menuitem', class: 'hbo-menu-item' + (it.danger ? ' is-danger' : ''),
          onclick: () => { closeMenu(); it.action(); },
        }, el('span', { class: 'hbo-menu-check', text: it.checked ? '✓' : '' }), it.label));
      }
    }
    document.body.append(menuEl);
    const r = anchor.getBoundingClientRect();
    const m = menuEl.getBoundingClientRect();
    let top = r.bottom + 4;
    if (top + m.height > window.innerHeight - 8) top = Math.max(8, r.top - m.height - 4);
    const left = Math.min(Math.max(8, r.right - m.width), window.innerWidth - m.width - 8);
    menuEl.style.top = top + 'px';
    menuEl.style.left = left + 'px';
    menuEl.querySelector('.hbo-menu-item')?.focus();
    setTimeout(() => {
      document.addEventListener('pointerdown', onMenuOutside, true);
      document.addEventListener('keydown', onMenuKey, true);
      window.addEventListener('scroll', closeMenu, true);
      window.addEventListener('resize', closeMenu);
    });
  }

  function projectMenu(anchor, p) {
    const current = groupFor(p.key);
    const items = [{ label: 'Move to group', header: true }];
    for (const g of config.groups) items.push({ label: g.name, checked: current === g.id, action: () => placeProject(p.key, g.id) });
    items.push({ label: 'Ungrouped', checked: current === UNGROUPED, action: () => placeProject(p.key, UNGROUPED) });
    items.push({ label: 'New group…', action: () => { const g = promptNewGroup(); if (g) placeProject(p.key, g.id); } });
    if (config.assignments[p.key] !== undefined) {
      const ruleGid = groupByRules(p.key);
      const ruleName = ruleGid === UNGROUPED ? 'Ungrouped' : config.groups.find((g) => g.id === ruleGid)?.name;
      items.push('sep', { label: `Follow prefix rules (→ ${ruleName})`, action: () => { delete config.assignments[p.key]; save(); render(); } });
    }
    if (p.children.length) {
      items.push('sep', { label: config.expanded[p.key] ? 'Fold other environments' : 'Show other environments', action: () => toggleProject(p.key) });
    }
    openMenu(anchor, items);
  }

  function groupMenu(anchor, g) {
    openMenu(anchor, [
      { label: 'Rename…', action: () => {
        const name = (window.prompt('Rename group', g.name) || '').trim();
        if (!name) return;
        config.groups.find((x) => x.id === g.id).name = name;
        save();
        render();
      } },
      { label: 'Edit prefix rules…', action: () => openSettings('groups', { focus: g.id }) },
      'sep',
      { label: 'Delete group', danger: true, action: () => {
        if (!window.confirm(`Delete the group "${g.name}"? Its apps move to Ungrouped.`)) return;
        deleteGroupFrom(config, g.id);
        save();
        render();
      } },
    ]);
  }

  // ---------------------------------------------------------------------------
  // Drag and drop
  // ---------------------------------------------------------------------------

  let drag = null;       // { type: 'project', key, el } | { type: 'group', gid, el }
  let dropTarget = null; // { gid, beforeKey } | { beforeGid }
  let dropLine = null;

  function clearDropUI() {
    dropLine?.remove();
    dropLine = null;
    S.root?.querySelectorAll('.is-drop-target').forEach((n) => n.classList.remove('is-drop-target'));
  }

  function showLine(parent, before) {
    if (!dropLine) dropLine = el('div', { class: 'hbo-dropline' });
    S.root.querySelectorAll('.is-drop-target').forEach((n) => n.classList.remove('is-drop-target'));
    parent.insertBefore(dropLine, before);
  }

  function nextByMidpoint(items, y) {
    return items.find((n) => { const r = n.getBoundingClientRect(); return y < r.top + r.height / 2; }) || null;
  }

  function wireDnD(root) {
    root.addEventListener('pointerdown', (e) => {
      const grip = e.target.closest('[data-drag]');
      if (!grip) return;
      const target = grip.dataset.drag === 'group' ? grip.closest('.hbo-group') : grip.closest('.hbo-project');
      if (target) target.draggable = true;
    });
    root.addEventListener('pointerup', () => root.querySelectorAll('[draggable="true"]').forEach((n) => { n.draggable = false; }));

    root.addEventListener('dragstart', (e) => {
      const t = e.target;
      if (t.classList?.contains('hbo-project')) drag = { type: 'project', key: t.dataset.key, el: t };
      else if (t.classList?.contains('hbo-group')) drag = { type: 'group', gid: t.dataset.gid, el: t };
      else return;
      closeMenu();
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', drag.key || drag.gid);
      requestAnimationFrame(() => drag?.el.classList.add('is-dragging'));
    });

    root.addEventListener('dragover', (e) => {
      if (!drag) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      const y = e.clientY;

      if (drag.type === 'group') {
        const groups = [...root.querySelectorAll(':scope > .hbo-group')].filter((g) => g !== drag.el && g.dataset.gid !== UNGROUPED);
        const before = nextByMidpoint(groups, y);
        const ungrouped = root.querySelector(`:scope > .hbo-group[data-gid="${UNGROUPED}"]`);
        showLine(root, before || ungrouped);
        dropTarget = { beforeGid: before ? before.dataset.gid : null };
        return;
      }

      const group = e.target.closest('.hbo-group');
      if (!group) return;
      const gid = group.dataset.gid;
      if (group.classList.contains('is-collapsed') || e.target.closest('.hbo-ghead')) {
        dropLine?.remove();
        root.querySelectorAll('.is-drop-target').forEach((n) => n.classList.remove('is-drop-target'));
        group.classList.add('is-drop-target');
        dropTarget = { gid, beforeKey: null };
        return;
      }
      const body = group.querySelector('.hbo-gbody');
      const blocks = [...body.querySelectorAll(':scope > .hbo-project')].filter((b) => b !== drag.el);
      const before = nextByMidpoint(blocks, y);
      showLine(body, before);
      dropTarget = { gid, beforeKey: before ? before.dataset.key : null };
    });

    root.addEventListener('drop', (e) => {
      if (!drag || !dropTarget) return;
      e.preventDefault();
      const d = drag;
      const t = dropTarget;
      endDrag();
      if (d.type === 'group') {
        const moving = config.groups.find((g) => g.id === d.gid);
        const rest = config.groups.filter((g) => g.id !== d.gid);
        const at = t.beforeGid ? rest.findIndex((g) => g.id === t.beforeGid) : -1;
        if (at < 0) rest.push(moving); else rest.splice(at, 0, moving);
        config.groups = rest;
        save();
        render();
      } else {
        placeProject(d.key, t.gid, t.beforeKey);
      }
    });

    root.addEventListener('dragend', endDrag);
  }

  function endDrag() {
    if (drag?.el) { drag.el.classList.remove('is-dragging'); drag.el.draggable = false; }
    drag = null;
    dropTarget = null;
    clearDropUI();
  }

  // ---------------------------------------------------------------------------
  // Sync status (reported by the platform)
  // ---------------------------------------------------------------------------

  const syncStatus = { state: 'ok', message: '' };

  function setSyncStatus(state, message = '') {
    syncStatus.state = state;
    syncStatus.message = message;
    updateControls();
    if (dialog.el?.open && dialog.tab === 'sync') renderDialog();
  }

  function applyRemote(remote) {
    config = normalize(remote);
    render();
    if (dialog.el?.open) { dialog.draft = clone(config); renderDialog(); }
  }

  // ---------------------------------------------------------------------------
  // Toolbar controls
  // ---------------------------------------------------------------------------

  function buildControls() {
    const anchor = document.querySelector('main form[action="/apps"]');
    S.controls = el('div', { class: 'hbo-theme hbo-controls' });
    if (anchor) anchor.before(S.controls);
    else S.list.closest('section')?.before(S.controls);
  }

  function updateControls() {
    const c = S.controls;
    if (!c) return;
    c.replaceChildren();
    if (S.active) {
      const syncTitle = syncStatus.state === 'error' ? 'Sync problem: ' + syncStatus.message : (syncStatus.message || 'Sync settings');
      c.append(...[
        (platform.syncIndicator || syncStatus.state === 'error') && el('button', {
          type: 'button', class: 'hbo-btn hbo-sync', 'data-state': syncStatus.state,
          title: syncTitle, 'aria-label': syncTitle, onclick: () => openSettings('sync'),
        }, icon('cloud')),
        el('button', { type: 'button', class: 'hbo-btn hbo-iconbtn', title: 'Settings', 'aria-label': 'Settings', onclick: () => openSettings('groups') }, icon('gear')),
        el('button', { type: 'button', class: 'hbo-btn is-ghost', title: 'Show the original Hatchbox list', onclick: () => setEnabled(false) }, 'Original view'),
      ].filter(Boolean));
    } else {
      c.append(el('button', { type: 'button', class: 'hbo-btn', title: 'Turn Hatchbox Enhancer back on', onclick: () => setEnabled(true) }, icon('folder'), 'Organized view'));
    }
  }

  // ---------------------------------------------------------------------------
  // Settings dialog (Groups / Sync / Backup)
  // ---------------------------------------------------------------------------

  const dialog = { el: null, tab: 'groups', draft: null, notice: '' };

  function openSettings(tab = 'groups', opts = {}) {
    closeMenu();
    // Turbo navigation swaps <body>, which detaches a dialog created on an earlier page.
    if (dialog.el && !dialog.el.isConnected) dialog.el = null;
    if (!dialog.el) {
      dialog.el = el('dialog', { class: 'hbo-theme hbo-dialog', 'aria-label': 'Hatchbox Enhancer settings' });
      dialog.el.addEventListener('close', () => { dialog.draft = null; dialog.notice = ''; });
      document.body.append(dialog.el);
    }
    dialog.tab = tab;
    dialog.draft = clone(config);
    dialog.notice = '';
    if (opts.suggest) {
      const found = suggestGroups(dialog.draft);
      dialog.draft.groups.push(...found);
      dialog.notice = found.length
        ? `Suggested ${found.length} group${found.length === 1 ? '' : 's'} from shared name prefixes. Review, then Save.`
        : 'No shared prefixes found (a prefix needs at least two projects). Add groups manually instead.';
    }
    if (opts.add) dialog.draft.groups.push(newGroup('New group'));
    if (!dialog.el.open) dialog.el.showModal();
    renderDialog();
    const focusId = opts.focus || (opts.add ? dialog.draft.groups[dialog.draft.groups.length - 1].id : null);
    if (focusId) {
      const card = dialog.el.querySelector(`[data-gid="${focusId}"]`);
      card?.scrollIntoView({ block: 'nearest' });
      card?.querySelector(opts.focus ? '.hbo-prefix-input' : '.hbo-input')?.focus();
    }
  }

  function suggestGroups(draft) {
    const taken = (k) => draft.assignments[k] !== undefined || draft.groups.some((g) => g.prefixes.some((p) => matchesPrefix(k, p)));
    const counts = new Map();
    for (const p of S.projects.values()) {
      if (taken(p.key)) continue;
      const seg = p.key.split('-')[0];
      if (seg) counts.set(seg, (counts.get(seg) || 0) + 1);
    }
    const out = [];
    for (const [seg, n] of counts) {
      if (n >= 2) out.push(newGroup(seg.length <= 3 ? seg.toUpperCase() : seg.charAt(0).toUpperCase() + seg.slice(1), [seg + '-']));
    }
    return out;
  }

  function renderDialog() {
    const d = dialog.el;
    if (!d) return;
    const tabs = [['groups', 'Groups'], ['sync', 'Sync'], ['backup', 'Import / Export']];
    const head = el('div', { class: 'hbo-dhead' },
      el('span', { class: 'hbo-dtitle', text: 'Settings' }),
      tabs.map(([id, label]) => el('button', {
        type: 'button', class: 'hbo-tab' + (dialog.tab === id ? ' is-active' : ''),
        onclick: () => { dialog.tab = id; renderDialog(); },
      }, label)),
      el('button', { type: 'button', class: 'hbo-ibtn hbo-dclose', 'aria-label': 'Close', onclick: () => d.close(), text: '✕' }));
    const body = el('div', { class: 'hbo-dbody' });
    const foot = el('div', { class: 'hbo-dfoot' });
    if (dialog.tab === 'groups') renderGroupsTab(body, foot);
    else if (dialog.tab === 'sync') renderSyncTab(body, foot);
    else renderBackupTab(body, foot);
    d.replaceChildren(head, body, foot);
  }

  function renderGroupsTab(body, foot) {
    const draft = dialog.draft;
    if (dialog.notice) body.append(el('div', { class: 'hbo-status', text: dialog.notice }));
    body.append(el('p', { class: 'hbo-help' },
      'Each group can auto-add projects whose name starts with a prefix, e.g. ', el('code', { text: 'acme-' }),
      '. Matching ignores the environment suffix, so ', el('code', { text: 'acme-api-staging' }), ' is the project ', el('code', { text: 'acme-api' }), '.'));

    if (!draft.groups.length) body.append(el('p', { class: 'hbo-help', text: 'No groups yet.' }));

    draft.groups.forEach((g, i) => {
      const card = el('div', { class: 'hbo-gcard', 'data-gid': g.id });
      const nameInput = el('input', {
        class: 'hbo-input', value: g.name, 'aria-label': 'Group name', placeholder: 'Group name',
        oninput: (e) => { g.name = e.target.value; },
      });
      const move = (delta) => {
        const j = i + delta;
        if (j < 0 || j >= draft.groups.length) return;
        [draft.groups[i], draft.groups[j]] = [draft.groups[j], draft.groups[i]];
        renderDialog();
      };
      card.append(el('div', { class: 'hbo-gcard-top' },
        nameInput,
        el('button', { type: 'button', class: 'hbo-ibtn', title: 'Move up', 'aria-label': 'Move group up', disabled: i === 0, onclick: () => move(-1), text: '↑' }),
        el('button', { type: 'button', class: 'hbo-ibtn', title: 'Move down', 'aria-label': 'Move group down', disabled: i === draft.groups.length - 1, onclick: () => move(1), text: '↓' }),
        el('button', { type: 'button', class: 'hbo-btn is-ghost is-sm is-danger', onclick: () => { deleteGroupFrom(draft, g.id); renderDialog(); } }, 'Delete')));

      const addPrefix = (input) => {
        const vals = input.value.split(/[\s,]+/).map((v) => v.trim().toLowerCase()).filter(Boolean);
        if (!vals.length) return;
        for (const v of vals) if (!g.prefixes.includes(v)) g.prefixes.push(v);
        renderDialog();
        dialog.el.querySelector(`[data-gid="${g.id}"] .hbo-prefix-input`)?.focus();
      };
      const prefixInput = el('input', {
        class: 'hbo-input hbo-prefix-input', placeholder: '+ prefix', 'aria-label': `Add a prefix rule to ${g.name || 'this group'}`,
        onkeydown: (e) => {
          if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); addPrefix(e.target); }
          else if (e.key === 'Backspace' && !e.target.value && g.prefixes.length) { g.prefixes.pop(); renderDialog(); dialog.el.querySelector(`[data-gid="${g.id}"] .hbo-prefix-input`)?.focus(); }
        },
        onblur: (e) => { if (e.target.value.trim()) addPrefix(e.target); },
      });
      card.append(el('div', { class: 'hbo-prefixes' },
        el('span', { text: g.prefixes.length ? 'Auto-add names starting with' : 'No prefix rules (manual only)' }),
        g.prefixes.map((p) => el('span', { class: 'hbo-prefix' }, p,
          el('button', { type: 'button', class: 'hbo-ibtn', 'aria-label': `Remove prefix ${p}`, onclick: () => { g.prefixes = g.prefixes.filter((x) => x !== p); renderDialog(); }, text: '×' }))),
        prefixInput));

      let matched = 0;
      let manual = 0;
      let elsewhere = 0;
      for (const p of S.projects.values()) {
        const byRule = groupByRules(p.key, draft) === g.id;
        const final = groupFor(p.key, draft);
        if (final === g.id && draft.assignments[p.key] === g.id && !byRule) manual++;
        else if (final === g.id) matched++;
        else if (byRule) elsewhere++;
      }
      const parts = [];
      if (matched) parts.push(el('span', {}, 'Matches ', el('b', { text: `${matched} project${matched === 1 ? '' : 's'}` })));
      if (manual) parts.push(el('span', {}, el('b', { text: String(manual) }), ' moved here manually'));
      if (elsewhere) parts.push(el('span', { text: `${elsewhere} matching moved elsewhere` }));
      if (!parts.length) parts.push(el('span', { text: 'Empty' }));
      card.append(el('div', { class: 'hbo-match' }, parts.flatMap((p, k) => (k ? [' · ', p] : [p]))));
      body.append(card);
    });

    body.append(el('p', { class: 'hbo-note' },
      'Where a project lands: ', el('b', { text: 'manual move' }), ' (drag or ⋯ menu) → ',
      el('b', { text: 'longest matching prefix' }), ' → Ungrouped. New Hatchbox apps are placed automatically.'));

    foot.append(
      el('button', { type: 'button', class: 'hbo-btn', onclick: () => { draft.groups.push(newGroup('New group')); renderDialog(); const inputs = dialog.el.querySelectorAll('.hbo-gcard .hbo-input:not(.hbo-prefix-input)'); const last = inputs[inputs.length - 1]; last?.focus(); last?.select(); } }, '+ Add group'),
      el('button', { type: 'button', class: 'hbo-btn is-ghost', onclick: () => {
        const found = suggestGroups(draft);
        draft.groups.push(...found);
        dialog.notice = found.length ? `Added ${found.length} suggested group${found.length === 1 ? '' : 's'}. Review, then Save.` : 'No more shared prefixes to suggest.';
        renderDialog();
      } }, 'Suggest groups'),
      el('span', { class: 'hbo-spacer' }),
      el('button', { type: 'button', class: 'hbo-btn', onclick: () => dialog.el.close() }, 'Cancel'),
      el('button', { type: 'button', class: 'hbo-btn is-primary', onclick: () => {
        draft.groups.forEach((g) => { g.name = g.name.trim() || 'Untitled group'; });
        config = normalize(draft);
        save();
        dialog.el.close();
        render();
      } }, 'Save'));
  }

  function renderSyncTab(body, foot) {
    if (syncStatus.state === 'error') {
      body.append(el('div', { class: 'hbo-status is-error' }, el('span', { class: 'hbo-dot is-failed' }), syncStatus.message));
    }
    platform.renderSyncInfo(body, { el, timeAgo, updatedAt: config.updatedAt });
    foot.append(el('span', { class: 'hbo-spacer' }), el('button', { type: 'button', class: 'hbo-btn', onclick: () => dialog.el.close() }, 'Close'));
  }

  function renderBackupTab(body, foot) {
    body.append(el('p', { class: 'hbo-help' },
      'Export your groups, prefix rules and ordering to a JSON file, or import one. Handy for backups or for sharing a setup with a teammate.'));
    if (dialog.notice) body.append(el('div', { class: 'hbo-status', text: dialog.notice }));
    const file = el('input', { type: 'file', accept: 'application/json,.json', style: 'display:none', onchange: async (e) => {
      const f = e.target.files[0];
      if (!f) return;
      try {
        const data = JSON.parse(await f.text());
        if (!data || !Array.isArray(data.groups)) throw new Error('not a Hatchbox Enhancer export');
        const incoming = normalize(data);
        if (!window.confirm(`Replace your current setup with "${f.name}" (${incoming.groups.length} group${incoming.groups.length === 1 ? '' : 's'})?`)) return;
        config = incoming;
        save();
        render();
        dialog.notice = `Imported ${incoming.groups.length} group${incoming.groups.length === 1 ? '' : 's'}.`;
      } catch (err) {
        dialog.notice = `Couldn't import that file: ${err.message}.`;
      }
      dialog.draft = clone(config);
      renderDialog();
    } });
    body.append(file);
    body.append(el('div', { class: 'hbo-row-actions' },
      el('button', { type: 'button', class: 'hbo-btn', onclick: () => {
        const blob = new Blob([JSON.stringify(config, null, 2)], { type: 'application/json' });
        const a = el('a', { href: URL.createObjectURL(blob), download: 'hatchbox-enhancer.json' });
        document.body.append(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      } }, 'Export JSON'),
      el('button', { type: 'button', class: 'hbo-btn', onclick: () => file.click() }, 'Import JSON…')));
    body.append(el('p', { class: 'hbo-note' }, el('b', { text: 'Reset' }), ': remove all groups and ordering in this browser (and on your other synced browsers).'));
    body.append(el('button', { type: 'button', class: 'hbo-btn is-ghost is-danger', onclick: () => {
      if (!window.confirm('Remove all groups, rules and ordering?')) return;
      config = defaultConfig();
      save();
      render();
      dialog.notice = 'Everything was reset.';
      dialog.draft = clone(config);
      renderDialog();
    } }, 'Reset everything'));
    foot.append(el('span', { class: 'hbo-spacer' }), el('button', { type: 'button', class: 'hbo-btn', onclick: () => dialog.el.close() }, 'Close'));
  }

  // ---------------------------------------------------------------------------
  // Lifecycle (works with Turbo navigation)
  // ---------------------------------------------------------------------------

  function setEnabled(on) {
    enabled = on;
    platform.setEnabled(on);
    if (on) activate(); else deactivate();
  }

  // Hatchbox's "Name" sort header above the list. Ordering is manual here, so it is hidden.
  function sortHeader() {
    const prev = S.list?.previousElementSibling;
    return prev && prev.querySelector('a[href*="sort="]') ? prev : null;
  }

  function activate() {
    S.active = true;
    S.list.style.display = 'none';
    const header = sortHeader();
    if (header) header.style.display = 'none';
    if (!S.root) {
      S.root = el('div', { class: 'hbo-theme hbo-root' });
      wireDnD(S.root);
      S.list.after(S.root);
    }
    S.root.style.display = '';
    render();
  }

  function restoreRows() {
    for (const r of S.rows) { cleanRow(r); S.list.append(r); }
  }

  function deactivate() {
    S.active = false;
    closeMenu();
    restoreRows();
    S.list.style.display = '';
    const header = sortHeader();
    if (header) header.style.display = '';
    if (S.root) S.root.style.display = 'none';
    updateControls();
  }

  function teardown() {
    if (!S.list) return;
    closeMenu();
    if (dialog.el?.open) dialog.el.close();
    dialog.el?.remove();
    dialog.el = null;
    restoreRows();
    S.list.style.display = '';
    const header = sortHeader();
    if (header) header.style.display = '';
    delete S.list.dataset.hboBooted;
    S.root?.remove();
    S.controls?.remove();
    Object.assign(S, { list: null, rows: [], root: null, controls: null, projects: new Map(), active: false });
  }

  function isAppsIndex() {
    return /^\/apps\/?$/.test(location.pathname);
  }

  function boot() {
    if (!isAppsIndex()) return;
    if (S.list && !document.contains(S.list)) teardown();
    const list = findList();
    if (!list || list.dataset.hboBooted) return;
    const rows = [...list.children].filter((r) => nameLink(r));
    if (!rows.length) return;
    list.dataset.hboBooted = '1';
    injectStyle();
    S.list = list;
    S.rows = rows;
    S.projects = collectProjects(rows);
    buildControls();
    if (enabled) activate();
    else updateControls();
  }

  let ready = false;
  document.addEventListener('turbo:load', () => { if (ready) boot(); });
  document.addEventListener('turbo:before-cache', teardown);
  platform.init?.({ setSyncStatus });
  platform.onExternalChange((remote) => {
    if (!remote || Number(remote.updatedAt) === config.updatedAt) return;
    applyRemote(remote);
  });

  Promise.all([platform.load(), platform.getEnabled()])
    .catch(() => [null, true])
    .then(([saved, on]) => {
      config = normalize(saved);
      enabled = on !== false;
      ready = true;
      boot();
      platform.start?.();
    });
}
