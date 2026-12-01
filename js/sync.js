import { getPayload, mergeRemote, onProgressChange } from "./progress.js";

// Öffentlicher Supabase-Anon-Key, absichtlich im Frontend. Zugriff nur über die RPCs.
const SUPABASE_URL = "https://pdhdzilewcizrnidstln.supabase.co";
const SUPABASE_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InBkaGR6aWxld2NpenJuaWRzdGxuIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTYxNDQxODAsImV4cCI6MjExMTcyMDE4MH0.tRYjGkf-51Lz22G0evTaQPGeBAPT4uv-HNAzaYR-4Gc";

const CODE_KEY = "lernapp.sync.v1";
const ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";
const PUSH_DELAY = 2000;

const LABELS = {
  bereit: "Bereit",
  laeuft: "Wird synchronisiert",
  synchronisiert: "Synchronisiert",
  offline: "Offline",
  fehler: "Fehler",
};

let status = "bereit";
let dirty = false;
let timer = null;
let chain = Promise.resolve();
let onSynced = () => {};

export function setSyncUiHook(fn) {
  onSynced = fn;
}

export function syncStatus() {
  return { state: status, label: LABELS[status] || LABELS.bereit };
}

export function normalizeCode(value) {
  return String(value || "").trim().toLowerCase().replace(/\s+/g, "");
}

function readMeta() {
  try {
    const raw = localStorage.getItem(CODE_KEY);
    if (!raw) return null;
    const data = JSON.parse(raw);
    if (data && typeof data.code === "string" && normalizeCode(data.code).length >= 20) return data;
  } catch {
    return null;
  }
  return null;
}

function saveCode(code) {
  localStorage.setItem(CODE_KEY, JSON.stringify({ code }));
}

function generateCode() {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  let raw = "";
  for (const byte of bytes) raw += ALPHABET[byte % ALPHABET.length];
  return raw.match(/.{1,4}/g).join("-");
}

export function ensureCode() {
  const existing = readMeta();
  if (existing) return existing.code;
  const code = generateCode();
  saveCode(code);
  return code;
}

function paintStatus() {
  const { state, label } = syncStatus();
  for (const el of document.querySelectorAll("[data-sync-status]")) {
    el.textContent = label;
    el.dataset.state = state;
  }
}

function setStatus(next) {
  status = next;
  paintStatus();
}

function stable(payload) {
  const cards = {};
  const source = payload?.cards && typeof payload.cards === "object" ? payload.cards : {};
  for (const id of Object.keys(source).sort()) cards[id] = source[id];
  return JSON.stringify({ version: 1, resetAt: Number(payload?.resetAt) || 0, cards });
}

function needsPush(local, remote) {
  if (!remote) return Object.keys(local.cards).length > 0 || (local.resetAt || 0) > 0;
  return stable(local) !== stable(remote);
}

function isOffline(error) {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return true;
  return !error?.status && (error?.name === "TypeError" || /network|fetch|failed/i.test(error?.message || ""));
}

async function rpc(name, body, { keepalive = false } = {}) {
  const response = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${name}`, {
    method: "POST",
    headers: {
      apikey: SUPABASE_KEY,
      Authorization: `Bearer ${SUPABASE_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
    keepalive,
  });
  if (!response.ok) {
    const error = new Error(`Sync ${response.status}`);
    error.status = response.status;
    throw error;
  }
  return response.json();
}

function enqueue(task) {
  const run = chain.then(task, task);
  chain = run.then(() => {}, () => {});
  return run;
}

async function doPush({ keepalive = false } = {}) {
  if (!dirty) return;
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    setStatus("offline");
    return;
  }
  const code = ensureCode();
  const payload = getPayload();
  setStatus("laeuft");
  try {
    await rpc("lernapp_put", { p_code: code, p_data: payload }, { keepalive });
    dirty = stable(getPayload()) !== stable(payload);
    setStatus("synchronisiert");
    if (dirty) schedulePush();
  } catch (error) {
    dirty = true;
    setStatus(isOffline(error) ? "offline" : "fehler");
  }
}

async function doSync() {
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    setStatus("offline");
    return;
  }
  const code = ensureCode();
  setStatus("laeuft");
  let remote = null;
  try {
    const rows = await rpc("lernapp_get", { p_code: code });
    remote = Array.isArray(rows) && rows[0] ? rows[0] : null;
  } catch (error) {
    setStatus(isOffline(error) ? "offline" : "fehler");
    return;
  }
  const changed = remote?.data ? mergeRemote(remote.data) : false;
  const local = getPayload();
  if (!needsPush(local, remote?.data || null)) {
    dirty = false;
    setStatus("synchronisiert");
    if (changed) onSynced();
    return;
  }
  try {
    await rpc("lernapp_put", { p_code: code, p_data: local });
    dirty = stable(getPayload()) !== stable(local);
    setStatus("synchronisiert");
    if (changed) onSynced();
    if (dirty) schedulePush();
  } catch (error) {
    dirty = true;
    setStatus(isOffline(error) ? "offline" : "fehler");
    if (changed) onSynced();
  }
}

function schedulePush() {
  clearTimeout(timer);
  timer = setTimeout(() => {
    enqueue(doPush);
  }, PUSH_DELAY);
}

export function syncNow() {
  return enqueue(doSync);
}

export async function adoptCode(raw) {
  const code = normalizeCode(raw);
  if (code.length < 20) {
    const error = new Error("kurz");
    error.code = "kurz";
    throw error;
  }
  saveCode(code);
  dirty = true;
  await syncNow();
}

export function startSync() {
  ensureCode();
  onProgressChange(() => {
    dirty = true;
    schedulePush();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") syncNow();
    else enqueue(() => doPush({ keepalive: true }));
  });
  window.addEventListener("online", () => syncNow());
  syncNow();
}
