// KI-Prüfung: Erfolg über einen Playwright-Mock, Fehler über die echte Edge Function.
// PLAYWRIGHT_PATH=/pfad/zu/playwright/index.mjs node tests/ki.mjs
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const playwright = await import(process.env.PLAYWRIGHT_PATH || "playwright");
const { chromium } = playwright.chromium ? playwright : playwright.default;
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const artifacts = "/opt/cursor/artifacts";
fs.mkdirSync(artifacts, { recursive: true });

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
      res.writeHead(404).end("missing");
      return;
    }
    res.writeHead(200, { "Content-Type": types[path.extname(file)] || "application/octet-stream" });
    res.end(data);
  });
});
await new Promise((resolve, reject) => {
  server.once("error", reject);
  server.listen(8080, "127.0.0.1", resolve);
});
const base = "http://127.0.0.1:8080/";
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
await context.addInitScript(() => {
  localStorage.setItem("lernapp.sync.v1", JSON.stringify({ code: "test-ki-pruefung-lernapp-0001" }));
});
const page = await context.newPage();
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));

const calls = [];
await page.route("**/functions/v1/lernapp-grade", async (route) => {
  const request = route.request();
  calls.push({
    body: request.postDataJSON(),
    authorization: request.headers().authorization || "",
    apikey: request.headers().apikey || "",
  });
  await route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({
      erfuellt: [0],
      fehlt: ["Ein Kernpunkt fehlt noch."],
      feedback: "Du hast den ersten Punkt getroffen. Ein Aspekt fehlt noch. Schau in die Musterlösung und hake nach, was wirklich dasteht.",
      score: 67,
      modell: "mock",
    }),
  });
});

async function openQuestion() {
  await page.getByRole("button", { name: /Unternehmensführung/ }).click();
  await page.getByRole("button", { name: "Offene Fragen", exact: true }).click();
  await page.getByRole("button", { name: /Jetzt lernen|Trotzdem üben/ }).click();
  await page.getByRole("textbox").waitFor();
}

try {
  await page.goto(base, { waitUntil: "domcontentloaded" });
  await page.getByRole("heading", { name: "Lernapp" }).waitFor();
  await openQuestion();
  if (!(await page.getByRole("button", { name: "Mit KI prüfen" }).isDisabled())) {
    throw new Error("KI-Knopf sollte ohne Text gesperrt sein");
  }
  await page.getByRole("textbox").fill("Die Strategie verbindet Ziele und Mittel.");
  await page.getByRole("button", { name: "Mit KI prüfen", exact: true }).click();
  await page.getByText("KI-Einschätzung").waitFor();
  await page.getByText("67", { exact: true }).waitFor();
  await page.getByText("Ein Kernpunkt fehlt noch.").waitFor();
  const firstChecked = await page.locator(".check input").first().isChecked();
  if (!firstChecked) throw new Error("Erster Kernpunkt wurde nicht abgehakt");
  if (calls.length !== 1) throw new Error(`Unerwartete Aufrufe: ${calls.length}`);
  const sent = calls[0];
  if (!sent.body.frage || !sent.body.musterloesung || !Array.isArray(sent.body.kernpunkte)) {
    throw new Error("Anfrage unvollständig");
  }
  if (sent.body.antwort !== "Die Strategie verbindet Ziele und Mittel.") throw new Error("Antwort fehlt");
  if (!sent.authorization.startsWith("Bearer ") || !sent.apikey) throw new Error("Auth-Header fehlen");
  await page.locator("#ki-ergebnis").evaluate((el) => el.scrollIntoView({ block: "start" }));
  await page.screenshot({ path: path.join(artifacts, "screenshot_ki_ergebnis.png") });
  console.log("screenshot screenshot_ki_ergebnis.png");

  await page.unroute("**/functions/v1/lernapp-grade");
  await page.getByRole("button", { name: "Zurück" }).click();
  await openQuestion();
  await page.getByRole("textbox").fill("Noch ein Versuch ohne Modell.");
  await page.getByRole("button", { name: "Mit KI prüfen", exact: true }).click();
  await page.locator("#ki-fehler").waitFor({ timeout: 20000 });
  const fehler = await page.locator("#ki-fehler").innerText();
  if (!fehler.includes("Die KI-Pruefung ist noch nicht eingerichtet.")) {
    throw new Error(`Unerwartete Fehlermeldung: ${fehler}`);
  }
  await page.getByRole("button", { name: "Nochmal versuchen", exact: true }).waitFor();
  await page.screenshot({ path: path.join(artifacts, "screenshot_ki_fehler.png") });
  console.log("screenshot screenshot_ki_fehler.png", fehler);

  await page.getByRole("button", { name: "Vergleichen", exact: true }).click();
  await page.getByRole("heading", { name: "Musterlösung" }).waitFor();
  if (await page.locator(".ki-score").count()) throw new Error("Selbstprüfung zeigt noch die KI-Wertung");
  if (await page.locator(".check input").first().isChecked()) throw new Error("Selbstprüfung ist schon abgehakt");
  if (errors.length) throw new Error(errors.join("\n"));
  console.log("ok");
} catch (error) {
  await page.screenshot({ path: "/tmp/ki-fail.png", fullPage: true }).catch(() => {});
  console.error("FEHLER", error);
  process.exitCode = 1;
} finally {
  await browser.close();
  server.close();
}
