let kurse = [];
let karten = [];
const byId = new Map();

export async function loadCatalog() {
  const response = await fetch("./data/katalog.json");
  if (!response.ok) throw new Error("katalog");
  return response.json();
}

export function setCatalog(data) {
  kurse = data.kurse;
  karten = [];
  byId.clear();
  for (const kurs of data.kurse) {
    for (const teil of kurs.teile) {
      for (const thema of teil.themen) {
        for (const karte of thema.karten) {
          const eintrag = {
            ...karte,
            kursId: kurs.id,
            kursName: kurs.name,
            teilId: teil.id,
            teilName: teil.name,
            themaId: thema.id,
            themaName: thema.name,
          };
          karten.push(eintrag);
          byId.set(karte.id, eintrag);
        }
      }
    }
  }
  return { kurse, karten };
}

export function getKurse() {
  return kurse;
}

export function getKarten() {
  return karten;
}

export function getKarte(id) {
  return byId.get(id);
}

export function kursTitel(kurs) {
  if (kurs.id === "bfi") return "BFI";
  if (kurs.id === "entrepreneurship") return "Entrepreneurship";
  if (kurs.id === "untf") return "Unternehmensführung";
  return kurs.name;
}
