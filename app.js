/* Writer's Flow — phone version.

   Same nine tabs as the computer version. The difference is where the thinking
   happens: here the model runs inside the browser, in worker.js, so the app
   keeps working with no signal once the model is on the device. */

'use strict';

import { TABS, TAB_BY_ID } from './prompts.js';

// Bump on every deploy, and keep identical to VERSION in sw.js.
const APP_VERSION = 'v5';

const HISTORY_LIMIT = 5;
const MODEL_MB = 811;   // q4    — measured from the Hugging Face CDN
const LIGHT_MB = 725;   // q4f16 — float16 build, smaller file and half the
                        //         runtime memory
const CACHED_FLAG = 'wf-model-cached';
const DTYPE_KEY = 'wf-dtype';

/* Signs that the GPU gave out rather than the code being wrong. Chrome reports
   a lost WebGPU device as a failure to build a compute pipeline, so the message
   names the pipeline and not the memory. Seen on an 8GB phone that loaded the
   model fine and then died on the first attention layer. */
const GPU_LOST = /Instance reference no longer exists|device.*lost|compute pipeline|OrtRun/i;

function storedDtype() {
  try { return localStorage.getItem(DTYPE_KEY) || null; } catch { return null; }
}

const modelSizeMb = () => (storedDtype() === 'q4f16' ? LIGHT_MB : MODEL_MB);

const $ = (id) => document.getElementById(id);

const el = {
  tabs: $('tabs'),
  panel: $('panel'),
  tabTitle: $('tabTitle'),
  tabDesc: $('tabDesc'),
  input: $('input'),
  counter: $('counter'),
  submitBtn: $('submitBtn'),
  clearBtn: $('clearBtn'),
  outputCard: $('outputCard'),
  output: $('output'),
  copyBtn: $('copyBtn'),
  exportBtn: $('exportBtn'),
  status: $('status'),
  statusText: $('statusText'),
  themeToggle: $('themeToggle'),
  menuToggle: $('menuToggle'),
  sidebar: $('sidebar'),
  scrim: $('scrim'),
  toast: $('toast'),
  historyWrap: $('historyWrap'),
  historyToggle: $('historyToggle'),
  historyList: $('historyList'),
  historyCount: $('historyCount'),
  version: $('version'),
  gate: $('gate'),
  gateTitle: $('gateTitle'),
  gateBody: $('gateBody'),
  gateAction: $('gateAction'),
  bar: $('bar'),
  barFill: $('barFill'),
  barLabel: $('barLabel'),
  installBtn: $('installBtn'),
};

const state = {};
TABS.forEach((t) => { state[t.id] = { input: '', output: '', history: [] }; });

let activeTab = TABS[0].id;
let isLoading = false;
let modelReady = false;
let requestId = 0;
let installEvent = null;
const fileProgress = new Map();

const worker = new Worker('./worker.js', { type: 'module' });

/* If the worker dies before it can answer — a failed import, an unsupported
   browser, a bad network — there is no message to react to, and without this
   the app sits on "Checking…" forever looking like it's still working. */
let answered = false;

function workerFailed(detail) {
  if (answered) return;
  answered = true;
  el.status.className = 'status is-error';
  el.statusText.textContent = "Couldn't start";
  showGate(
    "The app couldn't start",
    'The part that runs the model failed to load.<br><br>'
    + `<code class="detail">${escapeHtml(detail)}</code><br><br>`
    + 'If you are offline, connect and reload. Otherwise '
    + '<a href="./check.html">run the compatibility check</a>.',
    'Reload',
    () => window.location.reload(),
  );
}

worker.addEventListener('error', (e) => {
  console.error('worker error', e);
  workerFailed(e.message || 'The worker script failed to load.');
});

worker.addEventListener('messageerror', () => workerFailed('The worker sent something unreadable.'));

// Nothing here should take long — it only inspects the device, no downloads.
window.setTimeout(() => {
  workerFailed('Timed out waiting for the graphics check. The model library may have failed to load.');
}, 20000);

/* ------------------------------------------------------------- markdown */

function escapeHtml(text) {
  return text.replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

function inline(text) {
  return text
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>')
    .replace(/`([^`\n]+)`/g, '<code>$1</code>');
}

function renderMarkdown(raw) {
  const lines = escapeHtml(raw).split('\n');
  const html = [];
  let list = null;
  let paragraph = [];

  const flushParagraph = () => {
    if (paragraph.length) { html.push(`<p>${inline(paragraph.join(' '))}</p>`); paragraph = []; }
  };
  const closeList = () => { if (list) { html.push(`</${list}>`); list = null; } };
  const openList = (kind) => {
    if (list !== kind) { closeList(); html.push(`<${kind}>`); list = kind; }
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) { flushParagraph(); closeList(); continue; }

    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      flushParagraph(); closeList(); html.push('<hr>'); continue;
    }
    const heading = trimmed.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      flushParagraph(); closeList(); html.push(`<h3>${inline(heading[2])}</h3>`); continue;
    }
    const boldOnly = trimmed.match(/^\*\*(.+?)\*\*:?$/);
    if (boldOnly) {
      flushParagraph(); closeList(); html.push(`<h3>${inline(boldOnly[1])}</h3>`); continue;
    }
    const ordered = trimmed.match(/^\d+[.)]\s+(.*)$/);
    if (ordered) {
      flushParagraph(); openList('ol'); html.push(`<li>${inline(ordered[1])}</li>`); continue;
    }
    const bullet = trimmed.match(/^[-*•]\s+(.*)$/);
    if (bullet) {
      flushParagraph(); openList('ul'); html.push(`<li>${inline(bullet[1])}</li>`); continue;
    }
    closeList();
    paragraph.push(trimmed);
  }
  flushParagraph();
  closeList();
  return html.join('\n');
}

/* ---------------------------------------------------------------- views */

const currentTab = () => TAB_BY_ID[activeTab];

function buildTabs() {
  TABS.forEach((tab) => {
    const btn = document.createElement('button');
    btn.className = 'tab';
    btn.dataset.tab = tab.id;
    btn.innerHTML = `<span class="tab-icon">${tab.icon}</span><span></span>`;
    btn.lastElementChild.textContent = tab.label;
    btn.addEventListener('click', () => selectTab(tab.id));
    el.tabs.appendChild(btn);
  });
}

function selectTab(id) {
  if (id === activeTab) { closeSidebar(); return; }
  saveInput();
  el.panel.classList.add('is-switching');
  window.setTimeout(() => {
    activeTab = id;
    renderTab();
    el.panel.classList.remove('is-switching');
  }, 150);
  closeSidebar();
}

function renderTab() {
  const tab = currentTab();
  const data = state[activeTab];

  document.querySelectorAll('.tab').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.tab === activeTab);
  });

  el.tabTitle.textContent = tab.title;
  el.tabDesc.textContent = tab.desc;
  el.input.placeholder = tab.placeholder;
  el.input.value = data.input;
  el.submitBtn.textContent = tab.button;
  el.input.classList.remove('nudge');

  updateCounter();
  renderOutput(data.output);
  renderHistory();
}

function renderOutput(text) {
  if (!text) { el.outputCard.hidden = true; el.output.innerHTML = ''; return; }
  el.outputCard.hidden = false;
  el.output.innerHTML = renderMarkdown(text);
}

function showLoading() {
  el.outputCard.hidden = false;
  el.output.innerHTML =
    '<div class="loading"><span class="leaf">🍃</span><span>Thinking it over…</span></div>';
}

/* `detail` is the raw error text. It's tucked behind a disclosure rather than
   dropped, because the phone has no console — without this, diagnosing a
   failure there means reproducing it on a computer first. */
function showError(message, detail) {
  el.outputCard.hidden = false;
  el.output.innerHTML = `<p class="error-note">${escapeHtml(message)}</p>`
    + (detail
      ? `<details class="error-detail"><summary>What went wrong</summary>`
        + `<code class="detail">${escapeHtml(detail)}</code></details>`
      : '');
}

function setLoading(loading) {
  isLoading = loading;
  el.submitBtn.disabled = loading || !modelReady;
  el.submitBtn.textContent = loading ? 'Working…' : currentTab().button;
}

function updateCounter() {
  const text = el.input.value;
  const words = text.trim() ? text.trim().split(/\s+/).length : 0;
  const chars = text.length;
  el.counter.textContent =
    `${words} ${words === 1 ? 'word' : 'words'} · ${chars} ${chars === 1 ? 'character' : 'characters'}`;
}

const saveInput = () => { state[activeTab].input = el.input.value; };

/* -------------------------------------------------------------- history */

function renderHistory() {
  const items = state[activeTab].history;
  if (!items.length) { el.historyWrap.hidden = true; return; }

  el.historyWrap.hidden = false;
  el.historyCount.textContent = `(${items.length})`;
  el.historyList.innerHTML = '';

  items.forEach((entry) => {
    const btn = document.createElement('button');
    btn.className = 'history-item';
    btn.textContent = entry.input;
    btn.addEventListener('click', () => {
      const data = state[activeTab];
      data.input = entry.input;
      data.output = entry.output;
      el.input.value = entry.input;
      updateCounter();
      renderOutput(entry.output);
      toast('Restored');
    });
    el.historyList.appendChild(btn);
  });
}

function addHistory(tabId, input, output) {
  const items = state[tabId].history;
  items.unshift({ input, output });
  items.splice(HISTORY_LIMIT);
  if (tabId === activeTab) renderHistory();
}

/* ----------------------------------------------------------- the model */

function showGate(title, body, actionLabel, onAction) {
  el.gate.hidden = false;
  el.gateTitle.textContent = title;
  el.gateBody.innerHTML = body;
  if (actionLabel) {
    el.gateAction.hidden = false;
    el.gateAction.textContent = actionLabel;
    el.gateAction.onclick = onAction;
  } else {
    el.gateAction.hidden = true;
  }
}

const hideGate = () => { el.gate.hidden = true; el.bar.hidden = true; };

/* The GPU ran out of room. Offer the half-memory build rather than switching
   silently — it means fetching a different file, and starting an ~800MB
   download on someone's phone without asking is not ours to decide. */
function offerLighterModel(detail) {
  showGate(
    'This phone ran out of graphics memory',
    'The model loaded, but the phone gave up when it started writing. '
    + 'There is a lighter build that uses about half the memory while writing — '
    + 'same model, same quality.<br><br>'
    + `Switching means downloading it once (about ${LIGHT_MB} MB). `
    + '<strong>Use wifi.</strong><br><br>'
    + `<code class="detail">${escapeHtml(detail || '')}</code>`,
    'Use the lighter model',
    () => {
      try {
        localStorage.setItem(DTYPE_KEY, 'q4f16');
        localStorage.removeItem(CACHED_FLAG);
      } catch { /* private mode */ }
      window.location.reload();
    },
  );
}

function startDownload() {
  fileProgress.clear();
  el.gateAction.hidden = true;
  el.bar.hidden = false;
  el.barLabel.textContent = 'Starting…';
  el.gateTitle.textContent = 'Downloading the model';
  el.gateBody.innerHTML =
    'This happens once. Keep this screen open — you can close it afterwards and the app will still work offline.';
  worker.postMessage({ type: 'load', dtype: storedDtype() });
}

function renderProgress() {
  let loaded = 0;
  let total = 0;
  fileProgress.forEach((f) => { loaded += f.loaded; total += f.total; });
  if (!total) return;

  const pct = Math.min(100, (loaded / total) * 100);
  el.barFill.style.width = pct.toFixed(1) + '%';
  el.barLabel.textContent =
    `${(loaded / 1048576).toFixed(0)} MB of about ${modelSizeMb()} MB · ${pct.toFixed(0)}%`;
}

worker.addEventListener('message', (event) => {
  const msg = event.data;

  if (msg.type === 'support' || msg.type === 'error') answered = true;

  switch (msg.type) {
    case 'support':
      if (msg.ok) {
        if (localStorage.getItem(CACHED_FLAG)) {
          // Already downloaded once — load straight from the device's cache.
          showGate('Waking the model up', 'Reading it back from this device. No download needed.', null);
          el.bar.hidden = false;
          el.barLabel.textContent = 'Loading…';
          worker.postMessage({ type: 'load', dtype: storedDtype() });
        } else {
          showGate(
            'One download to go',
            `Writer's Flow needs to fetch the writing model — about <strong>${modelSizeMb()} MB</strong>, once. `
            + 'After that it stays on your phone and works with no signal.<br><br>'
            + '<strong>Use wifi, not mobile data.</strong>',
            'Download the model',
            startDownload,
          );
        }
      } else {
        showGate(
          "This phone can't run the app",
          msg.reason === 'no-webgpu'
            ? 'This browser has no WebGPU, which is what runs the model on your phone. '
              + 'On Android, Chrome on Android 12 or newer supports it. '
              + '<a href="./check.html">Run the compatibility check</a> for details.'
            : `The graphics system said: ${escapeHtml(msg.reason || 'unavailable')}. `
              + '<a href="./check.html">Run the compatibility check</a> for details.',
          null,
        );
        el.statusText.textContent = 'Not supported';
        el.status.className = 'status is-error';
      }
      break;

    case 'load-start':
      el.statusText.textContent = 'Loading…';
      break;

    case 'load-progress':
      fileProgress.set(msg.file, { loaded: msg.loaded, total: msg.total });
      renderProgress();
      break;

    case 'load-file-done':
      if (fileProgress.has(msg.file)) {
        const f = fileProgress.get(msg.file);
        fileProgress.set(msg.file, { loaded: f.total, total: f.total });
        renderProgress();
      }
      break;

    case 'ready':
      modelReady = true;
      localStorage.setItem(CACHED_FLAG, '1');
      hideGate();
      el.status.className = 'status is-ok';
      // Naming the build makes it obvious whether a switch actually took.
      el.statusText.textContent = msg.dtype === 'q4f16'
        ? 'Ready · offline · light'
        : 'Ready · offline';
      setLoading(false);
      break;

    case 'chunk': {
      if (msg.id !== requestId || !pendingTab) break;  // a stale run we've moved on from
      const data = state[pendingTab];
      data.output = (data.output || '') + msg.chunk;
      // Only paint if that tab is still the one on screen; the text keeps
      // accumulating either way, so switching back shows the finished result.
      if (activeTab === pendingTab) {
        el.output.innerHTML = renderMarkdown(data.output) + '<span class="caret"></span>';
      }
      break;
    }

    case 'done': {
      if (msg.id !== requestId) break;
      finish(msg.output);
      setLoading(false);
      break;
    }

    case 'error':
      console.error(msg);
      if (!modelReady) {
        showGate(
          'The model could not load',
          escapeHtml(msg.message || 'Unknown problem.')
          + '<br><br>If this keeps happening, <a href="./check.html">run the compatibility check</a>.',
          'Try again',
          startDownload,
        );
      } else if (GPU_LOST.test(msg.message || '') && storedDtype() !== 'q4f16') {
        offerLighterModel(msg.message);
      } else {
        showError('Something went wrong. Try again in a moment.', msg.message);
      }
      setLoading(false);
      break;
  }
});

function finish(output) {
  const tabId = pendingTab;
  if (!output || !output.trim()) {
    if (activeTab === tabId) {
      showError('The model came back empty. Try rewording your input, or run it again.');
    }
    return;
  }
  state[tabId].output = output;
  if (activeTab === tabId) renderOutput(output);
  addHistory(tabId, state[tabId].input, output);
}

/* ------------------------------------------------------------ generation */

let pendingTab = null;

function submit() {
  if (isLoading || !modelReady) return;

  const text = el.input.value.trim();
  if (!text) {
    el.input.classList.remove('nudge');
    void el.input.offsetWidth;
    el.input.classList.add('nudge');
    el.input.focus();
    return;
  }

  saveInput();
  const tab = currentTab();
  pendingTab = activeTab;
  state[activeTab].output = '';
  requestId += 1;

  setLoading(true);
  showLoading();

  worker.postMessage({
    type: 'generate',
    id: requestId,
    tabId: activeTab,
    system: tab.system,
    input: text,
    maxTokens: tab.maxTokens,
  });
}

/* --------------------------------------------------------------- extras */

function clearAll() {
  if (isLoading) worker.postMessage({ type: 'stop' });
  const data = state[activeTab];
  data.input = '';
  data.output = '';
  el.input.value = '';
  el.input.classList.remove('nudge');
  updateCounter();
  renderOutput('');
  el.input.focus();
}

function toast(message) {
  el.toast.textContent = message;
  el.toast.classList.add('is-visible');
  window.clearTimeout(toast._timer);
  toast._timer = window.setTimeout(() => el.toast.classList.remove('is-visible'), 1900);
}

async function copyOutput() {
  const text = state[activeTab].output;
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    toast('Copied to clipboard');
  } catch {
    const scratch = document.createElement('textarea');
    scratch.value = text;
    scratch.style.position = 'fixed';
    scratch.style.opacity = '0';
    document.body.appendChild(scratch);
    scratch.select();
    document.execCommand('copy');
    scratch.remove();
    toast('Copied to clipboard');
  }
}

function exportOutput() {
  const text = state[activeTab].output;
  if (!text) return;
  const tab = currentTab();
  const blob = new Blob(
    [`${tab.title}\n\n${state[activeTab].input}\n\n---\n\n${text}\n`],
    { type: 'text/plain;charset=utf-8' },
  );
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `writers-flow-${tab.id}.txt`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
  toast('Saved');
}

function setTheme(theme) {
  document.documentElement.dataset.theme = theme;
  el.themeToggle.textContent = theme === 'dark' ? '☀️ Day' : '🌙 Night';
  try { localStorage.setItem('wf-theme', theme); } catch { /* private mode */ }
}

/* Version readout.

   APP_VERSION alone would be misleading: app.js is fetched network-first, so it
   reports the newest version even while a stale service worker is still handing
   out old cached files — the exact situation this indicator exists to catch. So
   we also ask the worker in control what version *it* is, and show both whenever
   they disagree. */

function askWorkerVersion() {
  const controller = navigator.serviceWorker && navigator.serviceWorker.controller;
  if (!controller) return Promise.resolve(null);

  return new Promise((resolve) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = (e) => resolve((e.data && e.data.version) || null);
    // An old worker predating this feature never replies, which is itself the
    // answer: it's stale.
    window.setTimeout(() => resolve(null), 2500);
    controller.postMessage({ type: 'version' }, [channel.port2]);
  });
}

async function showVersion() {
  el.version.textContent = APP_VERSION;
  el.version.className = 'version';

  if (!('serviceWorker' in navigator)) return;

  const cached = await askWorkerVersion();

  if (!cached) {
    // No worker in control yet — normal on a first visit, before it activates.
    el.version.textContent = `${APP_VERSION} · no cache yet`;
  } else if (cached === APP_VERSION) {
    el.version.textContent = `${APP_VERSION} · up to date`;
    el.version.classList.add('is-ok');
  } else {
    el.version.textContent = `${APP_VERSION} · cache ${cached} — reload`;
    el.version.classList.add('is-stale');
    el.version.title = `This page is ${APP_VERSION} but the cache serving it is ${cached}. `
      + 'Reload once more to pick up the new version.';
  }
}

function openSidebar() {
  el.sidebar.classList.add('is-open');
  el.scrim.hidden = false;
  el.menuToggle.setAttribute('aria-expanded', 'true');
}

function closeSidebar() {
  el.sidebar.classList.remove('is-open');
  el.scrim.hidden = true;
  el.menuToggle.setAttribute('aria-expanded', 'false');
}

/* ----------------------------------------------------------------- init */

function init() {
  buildTabs();
  renderTab();
  setLoading(false);

  el.submitBtn.addEventListener('click', submit);
  el.clearBtn.addEventListener('click', clearAll);
  el.copyBtn.addEventListener('click', copyOutput);
  el.exportBtn.addEventListener('click', exportOutput);

  el.input.addEventListener('input', () => { updateCounter(); saveInput(); });
  el.input.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); submit(); }
  });

  el.historyToggle.addEventListener('click', () => {
    const open = el.historyToggle.getAttribute('aria-expanded') === 'true';
    el.historyToggle.setAttribute('aria-expanded', String(!open));
    el.historyList.hidden = open;
  });

  el.themeToggle.addEventListener('click', () => {
    setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
  });

  el.menuToggle.addEventListener('click', () => {
    if (el.sidebar.classList.contains('is-open')) closeSidebar(); else openSidebar();
  });
  el.scrim.addEventListener('click', closeSidebar);

  let stored = null;
  try { stored = localStorage.getItem('wf-theme'); } catch { /* private mode */ }
  setTheme(stored || (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'));

  // Offer "add to home screen" only when the browser says it's installable.
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    installEvent = e;
    el.installBtn.hidden = false;
  });
  el.installBtn.addEventListener('click', async () => {
    if (!installEvent) return;
    installEvent.prompt();
    await installEvent.userChoice;
    installEvent = null;
    el.installBtn.hidden = true;
  });

  worker.postMessage({ type: 'check', dtype: storedDtype() });

  showVersion();

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js')
      .then((reg) => reg.update())        // check for a new worker on every open
      .catch((e) => console.warn('SW failed', e));

    // Fires when a newly installed worker takes over, so the readout corrects
    // itself without needing another manual reload.
    navigator.serviceWorker.addEventListener('controllerchange', showVersion);
  }
}

document.addEventListener('DOMContentLoaded', init);
