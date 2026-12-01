/**
 * Bewertung offener Fragen.
 *
 * selfGrade ist die jetzige Umsetzung: die lernende Person hakt Kernpunkte selbst ab.
 * Es gibt keinen Netzwerk- und keinen KI-Aufruf und keine API-Keys.
 *
 * Später kann gradeOffeneFrage auf eine andere Funktion zeigen, die dieselbe
 * Rückgabe liefert und zum Beispiel einen kleinen Server fragt. Die App ruft
 * nur gradeOffeneFrage auf.
 *
 * Rückgabe:
 * { punkte, max, quote, bestanden, quelle }
 * quote liegt zwischen 0 und 1. bestanden ist true ab BESTANDEN_AB.
 */

export const BESTANDEN_AB = 0.6;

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
