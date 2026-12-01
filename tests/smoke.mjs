// Aufruf, sobald Playwright installiert ist:
// PLAYWRIGHT_PATH=/pfad/zu/playwright/index.mjs node tests/smoke.mjs
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { selfGrade } from "../js/grader.js";

const playwright = await import(process.env.PLAYWRIGHT_PATH || "playwright");
const { chromium } = playwright.chromium ? playwright : playwright.default;

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const artifacts = "/opt/cursor/artifacts";
fs.mkdirSync(artifacts, { recursive: true });

const passed = await selfGrade({
  kernpunkte: ["a", "b", "c", "d", "e"],
  checked: [true, true, true, false, false],
});
const failed = await selfGrade({
  kernpunkte: ["a", "b", "c"],
  checked: [true, false, false],
});
if (passed.punkte !== 3 || passed.max !== 5 || !passed.bestanden || passed.quelle !== "selbst") {
  throw new Error(`selfGrade bestanden falsch: ${JSON.stringify(passed)}`);
}
if (failed.bestanden || failed.punkte !== 1) {
  throw new Error(`selfGrade nicht bestanden falsch: ${JSON.stringify(failed)}`);
}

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
    res.writeHead(200, {
      "Content-Type": types[path.extname(file)] || "application/octet-stream",
      "Cache-Control": "no-cache",
    });
    res.end(data);
  });
});

await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const { port } = server.address();
const base = `http://127.0.0.1:${port}/`;
console.log("server", base);

const browser = await chromium.launch({
  executablePath: "/usr/bin/google-chrome",
  args: ["--no-sandbox", "--disable-dev-shm-usage"],
});
const context = await browser.newContext({
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
  locale: "de-DE",
});
const smokeCode = `test-smoke-${crypto.randomUUID().replaceAll("-", "")}`;
await context.addInitScript((code) => {
  localStorage.setItem("lernapp.sync.v1", JSON.stringify({ code }));
}, smokeCode);
const page = await context.newPage();
const errors = [];
page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
page.on("console", (msg) => {
  if (msg.type() === "error") errors.push(`console: ${msg.text()}`);
});

async function shot(name) {
  await page.screenshot({ path: path.join(artifacts, name) });
  console.log("screenshot", name);
}

try {
  await page.goto(base, { waitUntil: "domcontentloaded" });
  await page.getByRole("heading", { name: "Lernapp" }).waitFor();
  await shot("screenshot_start.png");

  await page.waitForFunction(async () => {
    const reg = await navigator.serviceWorker.getRegistration();
    return !!(reg && reg.active && reg.active.state === "activated");
  }, null, { timeout: 15000 });

  const manifest = await page.evaluate(async () => {
    const href = document.querySelector('link[rel="manifest"]').href;
    const response = await fetch(href);
    return { ok: response.ok, type: response.headers.get("content-type"), data: await response.json() };
  });
  if (!manifest.ok) throw new Error("Manifest nicht ladbar");
  if (manifest.data.name !== "Lernapp BBW") throw new Error(`name: ${manifest.data.name}`);
  if (manifest.data.short_name !== "Lernapp") throw new Error(`short_name: ${manifest.data.short_name}`);
  if (manifest.data.display !== "standalone") throw new Error(`display: ${manifest.data.display}`);
  if (!manifest.data.theme_color) throw new Error("theme_color fehlt");
  console.log("manifest ok", manifest.data.theme_color, manifest.type);

  const sw = await page.evaluate(async () => {
    const reg = await navigator.serviceWorker.getRegistration();
    return {
      scope: reg.scope,
      state: reg.active.state,
      script: reg.active.scriptURL,
    };
  });
  if (!sw.script.endsWith("/sw.js") || sw.state !== "activated") {
    throw new Error(`Service Worker: ${JSON.stringify(sw)}`);
  }
  console.log("service worker ok", sw.scope);

  await page.getByRole("button", { name: /Unternehmensführung/ }).click();
  await page.getByRole("button", { name: "Matern", exact: true }).click();
  await page.locator("#thema").selectOption("m-entwicklung");
  await page.getByRole("button", { name: "Karteikarten", exact: true }).click();
  await page.getByRole("button", { name: /Jetzt lernen/ }).click();
  await page.getByRole("button", { name: "Umdrehen", exact: true }).click();
  await page.getByRole("button", { name: "Wusste ich", exact: true }).waitFor();
  await shot("screenshot_karteikarte.png");
  await page.getByRole("button", { name: "Wusste ich", exact: true }).click();
  await page.getByRole("button", { name: "Zurück" }).click();

  await page.getByRole("button", { name: "Quiz", exact: true }).click();
  await page.getByRole("button", { name: /Jetzt lernen/ }).click();
  await page.locator(".option").first().click();
  const pruefen = page.getByRole("button", { name: "Antwort prüfen" });
  if (await pruefen.isVisible()) await pruefen.click();
  await page.getByRole("heading", { name: "Erklärung" }).waitFor();
  await page.locator(".options").scrollIntoViewIfNeeded();
  await shot("screenshot_quiz.png");
  await page.getByRole("button", { name: "Zurück" }).click();

  await page.getByRole("button", { name: "Offene Fragen", exact: true }).click();
  await page.getByRole("button", { name: /Jetzt lernen/ }).click();
  await page.getByRole("textbox").fill("Logischer Inkrementalismus verbindet Plan und Anpassung.");
  await page.getByRole("button", { name: "Vergleichen", exact: true }).click();
  await page.getByRole("heading", { name: "Musterlösung" }).waitFor();
  await page.locator(".check input").first().check();
  await page.locator(".score").waitFor();
  const score = await page.locator(".score").innerText();
  if (!/^1 von \d+ Punkten$/.test(score)) throw new Error(`Punkte: ${score}`);
  await page.locator("#kernpunkte").evaluate((el) => el.scrollIntoView({ block: "start" }));
  await shot("screenshot_offene_frage.png");
  await page.getByRole("button", { name: "Weiter", exact: true }).click();
  if (await page.getByRole("button", { name: "Zurück" }).isVisible()) {
    await page.getByRole("button", { name: "Zurück" }).click();
  }

  await page.getByRole("heading", { name: "Lernapp" }).waitFor();
  const before = await page.evaluate(() => localStorage.getItem("lernapp.fortschritt.v1"));
  const stored = JSON.parse(before);
  const ids = Object.keys(stored.cards);
  if (ids.length < 3) throw new Error(`Zu wenig Karten gespeichert: ${ids.length}`);
  console.log("gespeichert", ids.length, stored.cards[ids[0]]);

  await context.setOffline(true);
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.getByRole("heading", { name: "Lernapp" }).waitFor({ timeout: 10000 });
  const after = await page.evaluate(() => localStorage.getItem("lernapp.fortschritt.v1"));
  if (after !== before) throw new Error("Fortschritt nach Reload anders");
  const courseText = await page.getByRole("button", { name: /Unternehmensführung/ }).innerText();
  if (!courseText.includes("3 bearbeitet")) {
    throw new Error(`Fortschritt nicht sichtbar: ${courseText}`);
  }
  console.log("reload offline ok", courseText.replaceAll("\n", " | "));

  await page.goto(`${base}#/luecken`, { waitUntil: "domcontentloaded" });
  await page.getByRole("heading", { name: "Was fehlt noch" }).waitFor();
  await page.getByText("8,78").waitFor();
  await page.goto(`${base}#/schwach`, { waitUntil: "domcontentloaded" });
  await page.getByRole("heading", { name: "Schwache Karten" }).waitFor();
  const weakCount = await page.locator(".weak-row").count();
  if (weakCount < 1) throw new Error("Keine schwachen Karten");
  console.log("schwache karten", weakCount);

  await page.screenshot({ path: "/tmp/lernapp-schwach.png" });
  await page.goto(`${base}#/stand`, { waitUntil: "domcontentloaded" });
  await page.getByRole("heading", { name: "Fortschritt" }).waitFor();
  await page.screenshot({ path: "/tmp/lernapp-stand.png" });
  await page.goto(`${base}#/luecken`, { waitUntil: "domcontentloaded" });
  await page.screenshot({ path: "/tmp/lernapp-luecken.png" });
  await page.goto(`${base}#/mehr`, { waitUntil: "domcontentloaded" });
  await page.getByRole("heading", { name: "Einstellungen" }).waitFor();
  await page.screenshot({ path: "/tmp/lernapp-mehr.png" });
  await page.goto(base, { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: /BFI/ }).click();
  await page.getByRole("heading", { name: "Teil" }).waitFor();
  await page.screenshot({ path: "/tmp/lernapp-filter.png" });

  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto(base, { waitUntil: "domcontentloaded" });
  await page.getByRole("heading", { name: "Lernapp" }).waitFor();
  await page.screenshot({ path: "/tmp/lernapp-dark-start.png" });

  const noisy = errors.filter((line) => !/favicon/i.test(line));
  if (noisy.length) throw new Error(`Konsolenfehler:\n${noisy.join("\n")}`);
  console.log("ok");
} catch (error) {
  await page.screenshot({ path: "/tmp/lernapp-fail.png", fullPage: true }).catch(() => {});
  console.error("FEHLER", error);
  console.error("gemeldet", errors);
  process.exitCode = 1;
} finally {
  await browser.close();
  server.close();
}
