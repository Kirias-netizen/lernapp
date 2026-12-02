/**
 * Bewertung offener Fragen.
 *
 * selfGrade bleibt die Leitner-Wertung: die lernende Person hakt Kernpunkte ab
 * (von Hand oder nachdem die KI welche vorangehakt hat). Dabei gibt es keinen
 * Netzwerkzugriff.
 *
 * gradeMitKi fragt die Edge Function lernapp-grade. Der Modell-Schlüssel liegt
 * nur auf dem Server. Die App schickt die Antwort erst, wenn jemand auf
 * „Mit KI prüfen“ tippt.
 */

import { GRADE_URL, SUPABASE_KEY } from "./config.js";

export const BESTANDEN_AB = 0.6;
export const GRADE_TIMEOUT_MS = 25000;

const GENERIC = "Die KI-Prüfung hat nicht geklappt. Du kannst die Kernpunkte selbst abhaken.";

export class GradeError extends Error {
  constructor(message, extra = {}) {
    super(message);
    this.name = "GradeError";
    this.offline = Boolean(extra.offline);
    this.timeout = Boolean(extra.timeout);
    this.status = extra.status || 0;
  }
}

export async function selfGrade({ kernpunkte = [], checked = [] } = {}) {
  const max = Array.isArray(kernpunkte) ? kernpunkte.length : 0;
  let punkte = 0;
  for (let i = 0; i < max; i += 1) {
    if (checked[i]) punkte += 1;
  }
  const quote = max === 0 ? 1 : punkte / max;
  return {
    punkte,
    max,
    quote,
    bestanden: quote >= BESTANDEN_AB,
    quelle: "selbst",
  };
}

export async function gradeOffeneFrage(input) {
  return selfGrade(input);
}

function assertCardFits({ frage, musterloesung, kernpunkte }) {
  if (typeof frage !== "string" || frage.length > 1500) {
    throw new GradeError("Diese Karte kann die KI nicht prüfen. Hake die Kernpunkte selbst ab.");
  }
  if (typeof musterloesung !== "string" || musterloesung.length > 4000) {
    throw new GradeError("Diese Karte kann die KI nicht prüfen. Hake die Kernpunkte selbst ab.");
  }
  if (!Array.isArray(kernpunkte) || kernpunkte.length < 1 || kernpunkte.length > 12) {
    throw new GradeError("Diese Karte kann die KI nicht prüfen. Hake die Kernpunkte selbst ab.");
  }
  if (kernpunkte.some((punkt) => typeof punkt !== "string" || punkt.length > 400)) {
    throw new GradeError("Diese Karte kann die KI nicht prüfen. Hake die Kernpunkte selbst ab.");
  }
}

function readResult(payload, kernpunkte) {
  if (!payload || typeof payload !== "object") throw new GradeError(GENERIC);
  const erfuellt = payload.erfuellt;
  const validIndex = Array.isArray(erfuellt) && erfuellt.every((index) => (
    Number.isInteger(index) && index >= 0 && index < kernpunkte.length
  ));
  const fehlt = payload.fehlt;
  const validFehlt = Array.isArray(fehlt) && fehlt.every((item) => typeof item === "string");
  const feedback = typeof payload.feedback === "string" ? payload.feedback.trim() : "";
  const score = Number(payload.score);
  if (!validIndex || !validFehlt || !feedback || !Number.isFinite(score) || score < 0 || score > 100) {
    throw new GradeError(GENERIC);
  }
  return {
    erfuellt,
    fehlt: fehlt.map((item) => item.trim()).filter(Boolean),
    feedback,
    score: Math.round(score),
    modell: typeof payload.modell === "string" ? payload.modell : "",
  };
}

export async function gradeMitKi({ frage, musterloesung, kernpunkte, antwort, signal } = {}) {
  const text = String(antwort || "").trim();
  if (text.length < 3) {
    throw new GradeError("Schreib mindestens 3 Zeichen, dann kann die KI prüfen.");
  }
  if (text.length > 4000) {
    throw new GradeError("Die Antwort ist zu lang. Kürze sie auf 4000 Zeichen oder hake selbst ab.");
  }
  assertCardFits({ frage, musterloesung, kernpunkte });
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    throw new GradeError("Keine Verbindung. Du kannst die Kernpunkte selbst abhaken.", { offline: true });
  }

  let response;
  try {
    response = await fetch(GRADE_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${SUPABASE_KEY}`,
        apikey: SUPABASE_KEY,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        frage,
        musterloesung,
        kernpunkte,
        antwort: text,
      }),
      signal,
    });
  } catch (error) {
    if (error?.name === "AbortError") throw error;
    throw new GradeError("Keine Verbindung. Du kannst die Kernpunkte selbst abhaken.", { offline: true });
  }

  let payload = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }
  if (!response.ok) {
    const fehler = payload && typeof payload.fehler === "string" ? payload.fehler.trim() : "";
    throw new GradeError(fehler || GENERIC, { status: response.status });
  }
  return readResult(payload, kernpunkte);
}
