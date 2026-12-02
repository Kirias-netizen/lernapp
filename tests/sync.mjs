// Zwei Browser-Kontexte gegen die echte Supabase-URL.
// PLAYWRIGHT_PATH=/pfad/zu/playwright/index.mjs node tests/sync.mjs
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const playwright = await import(process.env.PLAYWRIGHT_PATH || "playwright");
const { chromium } = playwright.chromium ? playwright : playwright.default;

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const artifacts = "/opt/cursor/artifacts";
fs.mkdirSync(artifacts, { recursive: true });

const SUPABASE_URL = "https://pdhdzilewcizrnidstln.supabase.co";
const SUPABASE_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InBkaGR6aWxld2NpenJuaWRzdGxuIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTYxNDQxODAsImV4cCI6MjExMTcyMDE4MH0.tRYjGkf-51Lz22G0evTaQPGeBAPT4uv-HNAzaYR-4Gc";
const code = `test-${crypto.randomUUID().replaceAll("-", "")}`;
if (!code.startsWith("test-") || code.length < 20) throw new Error(code);

const types = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json",
  ".png": "image/png",
};

const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  let pathname = decodeURIComponent(url.pathname);
  if (pathname.endsWith("/")) pathname += "index.html";
  const rel = pathname.replace(/^\/+/, "");
  const file = path.resolve(root, rel);
  if (file !== root && !file.startsWith(`${root}${path.sep}`)) {
    res.writeHead(403).end();
    return;
  }
  fs.readFile(file, (error, data) => {
    if (error) {
      res.writeHead(404).end("nicht gefunden");
      return;
    }
    res.writeHead(200, { "Content-Type": types[path.extname(file)] || "application/octet-stream" });
    res.end(data);
  });
});

await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const { port } = server.address();
const base = `http://127.0.0.1:${port}/`;
console.log("server", base, "code", code);

async function serverCards() {
  const response = await fetch(`${SUPABASE_URL}/rest/v1/rpc/lernapp_get`, {
    method: "POST",
    headers: {
      apikey: SUPABASE_KEY,
      Authorization: `Bearer ${SUPABASE_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ p_code: code }),
  });
  if (!response.ok) throw new Error(`get ${response.status}`);
  const rows = await response.json();
  return rows[0]?.data?.cards || {};
}

async function waitForCount(count) {
  const start = Date.now();
  let last = {};
  while (Date.now() - start < 20000) {
    last = await serverCards();
    if (Object.keys(last).length >= count) return last;
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  throw new Error(`Server hat ${Object.keys(last).length} Karten, erwartet ${count}`);
}

function contextOptions() {
  return {
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    locale: "de-DE",
  };
}

async function learnOne(page) {
  await page.getByRole("button", { name: /Unternehmensführung/ }).click();
  await page.getByRole("button", { name: "Karteikarten", exact: true }).click();
  await page.getByRole("button", { name: /Jetzt lernen|Trotzdem üben/ }).click();
  await page.getByRole("button", { name: "Umdrehen", exact: true }).click();
  await page.getByRole("button", { name: "Wusste ich", exact: true }).click();
}

const browser = await chromium.launch({
  executablePath: "/usr/bin/google-chrome",
  args: ["--no-sandbox", "--disable-dev-shm-usage"],
});

const contextA = await browser.newContext(contextOptions());
await contextA.addInitScript((syncCode) => {
  localStorage.setItem("lernapp.sync.v1", JSON.stringify({ code: syncCode }));
}, code);
const pageA = await contextA.newPage();
const contextB = await browser.newContext(contextOptions());
const pageB = await contextB.newPage();
const errors = [];
for (const page of [pageA, pageB]) {
  page.on("pageerror", (error) => errors.push(error.message));
}

try {
  await pageA.goto(base, { waitUntil: "domcontentloaded" });
  await pageA.getByRole("heading", { name: "Lernapp" }).waitFor();
  await pageA.waitForFunction(async () => {
    const reg = await navigator.serviceWorker.getRegistration();
    return !!(reg && reg.active && reg.active.state === "activated");
  }, null, { timeout: 15000 });
  const swText = await (await pageA.request.get(`${base}sw.js`)).text();
  if (!swText.includes('const CACHE_VERSION = "4"')) throw new Error("Cache-Version nicht erhöht");
  if (!swText.includes("supabase.co")) throw new Error("Service Worker lässt Supabase nicht aus");

  await learnOne(pageA);
  const first = await waitForCount(1);
  console.log("gerät A auf dem server", Object.keys(first));
  await pageA.getByRole("button", { name: "Zurück" }).click();
  await pageA.getByRole("link", { name: "Mehr" }).click();
  await pageA.locator("[data-sync-status][data-state='synchronisiert']").waitFor({ timeout: 15000 });
  await pageA.locator("#sync-code").waitFor();
  const shownA = (await pageA.locator("#sync-code").innerText()).replace(/\s+/g, "");
  if (shownA !== code) throw new Error(`Code angezeigt: ${shownA}`);
  await pageA.screenshot({ path: path.join(artifacts, "screenshot_sync.png") });
  console.log("screenshot screenshot_sync.png");

  await pageB.goto(base, { waitUntil: "domcontentloaded" });
  await pageB.getByRole("heading", { name: "Lernapp" }).waitFor();
  await pageB.getByRole("link", { name: "Mehr" }).click();
  await pageB.getByRole("textbox", { name: /Code von anderem Gerät/ }).fill(code);
  await pageB.getByRole("button", { name: "Code übernehmen", exact: true }).click();
  await pageB.getByText("Code übernommen").waitFor({ timeout: 15000 });
  const shownB = (await pageB.locator("#sync-code").innerText()).replace(/\s+/g, "");
  if (shownB !== code) throw new Error(`B zeigt ${shownB}`);
  await pageB.getByRole("link", { name: "Start" }).click();
  await pageB.getByRole("button", { name: /Unternehmensführung/ }).filter({ hasText: "1 bearbeitet" }).waitFor({ timeout: 10000 });
  await pageB.screenshot({ path: path.join(artifacts, "screenshot_sync_zweites_geraet.png") });
  console.log("screenshot screenshot_sync_zweites_geraet.png");

  await learnOne(pageB);
  const second = await waitForCount(2);
  console.log("beide karten", Object.keys(second));

  await pageA.goto(base, { waitUntil: "domcontentloaded" });
  await pageA.getByRole("heading", { name: "Lernapp" }).waitFor();
  await pageA.getByRole("button", { name: /Unternehmensführung/ }).filter({ hasText: "2 bearbeitet" }).waitFor({ timeout: 15000 });
  console.log("gerät A sieht die karte von B");

  await contextA.setOffline(true);
  await pageA.reload({ waitUntil: "domcontentloaded" });
  await pageA.getByRole("heading", { name: "Lernapp" }).waitFor({ timeout: 10000 });
  await pageA.locator("[data-sync-status][data-state='offline']").waitFor({ timeout: 10000 });
  const offlineText = await pageA.getByRole("button", { name: /Unternehmensführung/ }).innerText();
  if (!offlineText.includes("2 bearbeitet")) throw new Error(`Offline-Stand verloren: ${offlineText}`);
  console.log("offline bleibt der stand");

  if (errors.length) throw new Error(errors.join("\n"));
  console.log("ok");
} catch (error) {
  await pageA.screenshot({ path: "/tmp/lernapp-sync-a.png", fullPage: true }).catch(() => {});
  await pageB.screenshot({ path: "/tmp/lernapp-sync-b.png", fullPage: true }).catch(() => {});
  console.error("FEHLER", error);
  process.exitCode = 1;
} finally {
  await browser.close();
  server.close();
}
