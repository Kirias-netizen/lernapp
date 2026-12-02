import { loadCatalog, setCatalog, getKurse, getKarten, getKarte, kursTitel } from "./catalog.js";
import {
  getRecord,
  isDue,
  isWeak,
  recordAnswer,
  statsFor,
  weakCards,
  exportProgress,
  importProgress,
  resetProgress,
  BOX_INTERVAL_DAYS,
} from "./progress.js";
import { gradeMitKi, gradeOffeneFrage, BESTANDEN_AB, GRADE_TIMEOUT_MS, GradeError } from "./grader.js";
import { lueckenStand, lueckenAbschnitte } from "./luecken.js";
import { adoptCode, ensureCode, setSyncUiHook, startSync, syncStatus } from "./sync.js";

const MODE_LABEL = {
  karteikarte: "Karteikarten",
  mc: "Quiz",
  offen: "Offene Fragen",
  mix: "Mix",
};

const TYP_LABEL = {
  karteikarte: "Karteikarte",
  mc: "Quiz",
  offen: "Offene Frage",
};

const ui = {
  view: "home",
  courseId: null,
  teilId: null,
  themaId: null,
  mode: "karteikarte",
  session: null,
  message: "",
  confirm: false,
};

const app = document.querySelector("#app");

function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  }[ch]));
}

function shuffle(list) {
  const copy = [...list];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function formatPercent(percent) {
  if (!percent || percent <= 0) return "0 %";
  if (percent < 10) {
    return `${percent.toLocaleString("de-DE", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} %`;
  }
  return `${Math.round(percent).toLocaleString("de-DE")} %`;
}

function barWidth(stats) {
  if (stats.seen > 0 && stats.percent < 2) return 2;
  return Math.min(100, stats.percent);
}

function cardsLabel(count) {
  return count === 1 ? "1 Karte" : `${count} Karten`;
}

function freshPhase() {
  return {
    flipped: false,
    picked: [],
    checked: false,
    correct: false,
    offenText: "",
    revealed: false,
    ticks: [],
    committed: false,
    ki: null,
    kiResult: null,
    kiError: "",
    abort: null,
  };
}

function filteredCards({ courseId, teilId, themaId, mode }) {
  return getKarten().filter((card) => {
    if (courseId && card.kursId !== courseId) return false;
    if (teilId && card.teilId !== teilId) return false;
    if (themaId && card.themaId !== themaId) return false;
    if (mode === "karteikarte" || mode === "mc" || mode === "offen") return card.typ === mode;
    return true;
  });
}

function currentSelection() {
  return filteredCards({
    courseId: ui.courseId,
    teilId: ui.teilId,
    themaId: ui.themaId,
    mode: ui.mode,
  });
}

function startSession(opts) {
  let list;
  if (opts.ids) {
    list = opts.ids.map((id) => getKarte(id)).filter(Boolean);
  } else {
    list = filteredCards(opts);
    if (opts.weakOnly) {
      list = list.filter((card) => isWeak(card.id));
    } else if (opts.dueOnly) {
      const due = list.filter((card) => isDue(card.id));
      list = due.length ? due : (opts.fallbackAll ? list : []);
    }
  }
  if (!list.length) return false;
  const cards = shuffle(list);
  ui.session = {
    cards,
    index: 0,
    mode: opts.mode || "mix",
    replayIds: cards.map((card) => card.id),
    phase: freshPhase(),
    stats: { known: 0, unknown: 0, punkte: 0, max: 0 },
  };
  if ((location.hash || "#/") === "#/lernen") applyRoute();
  else location.hash = "#/lernen";
  return true;
}

function currentCard() {
  return ui.session?.cards[ui.session.index];
}

function commit(knew, punkte = 0, max = 0) {
  const session = ui.session;
  if (!session || session.phase.committed) return;
  session.phase.committed = true;
  recordAnswer(currentCard().id, knew);
  if (knew) session.stats.known += 1;
  else session.stats.unknown += 1;
  session.stats.punkte += punkte;
  session.stats.max += max;
}

function nextCard() {
  const session = ui.session;
  if (session.index + 1 >= session.cards.length) {
    location.hash = "#/fertig";
    return;
  }
  session.index += 1;
  session.phase = freshPhase();
  render();
}

async function pruefenMitKi() {
  const session = ui.session;
  const card = currentCard();
  if (!session || card.typ !== "offen" || session.phase.ki === "loading" || session.phase.revealed) return;
  const phase = session.phase;
  const cardId = card.id;
  phase.abort?.();
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, GRADE_TIMEOUT_MS);
  phase.abort = () => {
    clearTimeout(timer);
    controller.abort();
  };
  phase.ki = "loading";
  phase.kiError = "";
  render();
  try {
    const result = await gradeMitKi({
      frage: card.frage,
      musterloesung: card.antwort,
      kernpunkte: card.bewertung || [],
      antwort: phase.offenText,
      signal: controller.signal,
    });
    if (!ui.session || currentCard()?.id !== cardId || ui.session.phase !== phase) return;
    phase.ki = "ok";
    phase.kiResult = result;
    phase.kiError = "";
    phase.revealed = true;
    phase.ticks = (card.bewertung || []).map((_, index) => result.erfuellt.includes(index));
    render();
  } catch (error) {
    if (!ui.session || currentCard()?.id !== cardId || ui.session.phase !== phase) return;
    if (error?.name === "AbortError" && !timedOut) {
      if (ui.session?.phase === phase) {
        phase.ki = null;
        if (ui.view === "study") render();
      }
      return;
    }
    phase.ki = "error";
    phase.revealed = false;
    if (timedOut) {
      phase.kiError = "Das hat zu lange gedauert. Versuch es noch einmal oder hake selbst ab.";
    } else if (error instanceof GradeError) {
      phase.kiError = error.message;
    } else {
      phase.kiError = "Die KI-Prüfung hat nicht geklappt. Du kannst die Kernpunkte selbst abhaken.";
    }
    render();
  } finally {
    clearTimeout(timer);
    if (ui.session?.phase === phase) phase.abort = null;
  }
}

async function finishOpenIfNeeded() {
  const session = ui.session;
  const card = currentCard();
  if (!session || card.typ !== "offen" || session.phase.committed || !session.phase.revealed) return;
  const result = await gradeOffeneFrage({
    frage: card.frage,
    antwort: card.antwort,
    kernpunkte: card.bewertung || [],
    text: session.phase.offenText,
    checked: session.phase.ticks,
  });
  commit(result.bestanden, result.punkte, result.max);
}

function gradeMc() {
  const session = ui.session;
  const card = currentCard();
  if (session.phase.checked) return;
  const want = [...card.richtig].sort((a, b) => a - b);
  const got = [...session.phase.picked].sort((a, b) => a - b);
  const ok = want.length === got.length && want.every((value, index) => value === got[index]);
  session.phase.checked = true;
  session.phase.correct = ok;
  commit(ok);
}

function pips(id) {
  const box = getRecord(id)?.box || 0;
  const dots = [1, 2, 3, 4, 5]
    .map((n) => `<i class="${n <= box ? "on" : ""}"></i>`)
    .join("");
  const label = box ? `Box ${box} von 5` : "Neue Karte";
  return `<span class="pips" role="img" aria-label="${label}">${dots}</span>`;
}

function sourceLine(card) {
  const page = card.source?.seite;
  const file = card.source?.file || "Quelle";
  const pageText = page ? ` · S. ${page}` : "";
  const fileHtml = esc(file).replaceAll(/([._\-])/g, "$1<wbr>");
  return `<p class="source">Quelle: ${fileHtml}${esc(pageText)}</p>`;
}

function icon(path) {
  return `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="${path}"/></svg>`;
}

const ICONS = {
  start: "M4 10.5 12 4l8 6.5V20a1 1 0 0 1-1 1h-5.2v-6.2H10.2V21H5a1 1 0 0 1-1-1z",
  stand: "M4 19h16v2H4zm1-3h3V8H5zm5 0h3V4h-3zm5 0h3v-6h-3z",
  weak: "M12 3 2.8 19.2A1.2 1.2 0 0 0 3.9 21h16.2a1.2 1.2 0 0 0 1.1-1.8zM11 10h2v5h-2zm0 6.2h2V18h-2z",
  more: "M5 7h14v2H5zm0 4h14v2H5zm0 4h10v2H5z",
};

function tabbar() {
  const items = [
    ["/", "Start", "start", ui.view === "home"],
    ["/stand", "Stand", "stand", ui.view === "progress"],
    ["/schwach", "Schwach", "weak", ui.view === "weak"],
    ["/mehr", "Mehr", "more", ui.view === "settings" || ui.view === "gaps"],
  ];
  return `<nav class="tabbar">${items
    .map(([href, label, key, on]) => {
      return `<a class="tab" href="#${href}" ${on ? 'aria-current="page"' : ""}>${icon(ICONS[key])}<span>${label}</span></a>`;
    })
    .join("")}</nav>`;
}

function shell(content) {
  return `<div class="screen">${content}</div>${tabbar()}`;
}

function selectionPanel(kurs) {
  const teile = kurs.teile;
  const chips = [`<button type="button" class="chip" data-action="teil" data-id="alle" aria-pressed="${ui.teilId ? "false" : "true"}">Alle</button>`]
    .concat(teile.map((teil) => {
      const on = ui.teilId === teil.id;
      return `<button type="button" class="chip" data-action="teil" data-id="${esc(teil.id)}" aria-pressed="${on}">${esc(teil.name)}</button>`;
    }))
    .join("");

  const sichtbareTeile = ui.teilId ? teile.filter((teil) => teil.id === ui.teilId) : teile;
  const options = sichtbareTeile.map((teil) => {
    const inner = teil.themen.map((thema) => {
      const selected = ui.themaId === thema.id ? " selected" : "";
      return `<option value="${esc(thema.id)}"${selected}>${esc(thema.name)}</option>`;
    }).join("");
    if (!ui.teilId && teile.length > 1) return `<optgroup label="${esc(teil.name)}">${inner}</optgroup>`;
    return inner;
  }).join("");

  const modes = ["karteikarte", "mc", "offen", "mix"].map((mode) => {
    return `<button type="button" class="mode" data-action="mode" data-id="${mode}" aria-pressed="${ui.mode === mode}">${MODE_LABEL[mode]}</button>`;
  }).join("");

  const pool = currentSelection();
  const due = pool.filter((card) => isDue(card.id));
  let hint = "";
  let button = "";
  if (!pool.length) {
    hint = "Für diese Auswahl gibt es keine Karten.";
    button = `<button type="button" class="primary" disabled>Jetzt lernen</button>`;
  } else if (!due.length) {
    hint = "Nichts ist fällig. Du kannst den Stoff trotzdem noch einmal üben.";
    button = `<button type="button" class="primary" data-action="start" data-due="0">Trotzdem üben · ${cardsLabel(pool.length)}</button>`;
  } else {
    hint = due.length === 1 ? "1 Karte ist fällig." : `${due.length} Karten sind fällig.`;
    button = `<button type="button" class="primary" data-action="start" data-due="1">Jetzt lernen · ${cardsLabel(due.length)}</button>`;
  }

  return `<div class="auswahl" id="auswahl">
    <h2 class="sec">Teil</h2>
    <div class="chips">${chips}</div>
    <label class="field">Thema
      <select id="thema">
        <option value="">Alle Themen</option>
        ${options}
      </select>
    </label>
    <h2 class="sec">Lernmodus</h2>
    <div class="modes">${modes}</div>
    <div class="cta">
      <p class="hint">${hint}</p>
      ${button}
    </div>
  </div>`;
}

function renderHome() {
  const kurse = getKurse();
  const cards = kurse.map((kurs) => {
    const eigene = getKarten().filter((card) => card.kursId === kurs.id);
    const stats = statsFor(eigene);
    const on = ui.courseId === kurs.id;
    const namen = kurs.teile.map((teil) => teil.name).join(", ");
    const panel = on ? selectionPanel(kurs) : "";
    return `<div class="course-block">
      <button type="button" class="course" data-action="course" data-id="${esc(kurs.id)}" aria-pressed="${on}">
        <span class="course-top">
          <span class="course-title">${esc(kursTitel(kurs))}</span>
          <span class="course-pct">${formatPercent(stats.percent)}</span>
        </span>
        <span class="course-sub">${cardsLabel(stats.total)} · ${esc(namen)}</span>
        <span class="bar" aria-hidden="true"><span style="width:${barWidth(stats)}%"></span></span>
        <span class="course-meta">${stats.seen} bearbeitet · ${stats.due} fällig</span>
      </button>
      ${panel}
    </div>`;
  }).join("");

  const startHint = ui.courseId
    ? ""
    : `<p class="hint">Wähl einen Kurs. Oder misch unten alles.</p>`;
  const alle = getKarten();
  const alleFaellig = alle.filter((card) => isDue(card.id));
  const mixCount = alleFaellig.length || alle.length;

  const sync = syncStatus();
  return shell(`<header class="hero">
      <p class="brand">BBW · 7. Semester</p>
      <h1>Lernapp</h1>
      <p class="sync-pill" data-sync-status data-state="${esc(sync.state)}">${esc(sync.label)}</p>
    </header>
    <h2 class="sec">Kurs</h2>
    <div class="courses">${cards}</div>
    <div class="cta">
      ${startHint}
      <button type="button" class="secondary" data-action="mix-all">Alles mischen · ${cardsLabel(mixCount)}</button>
    </div>`);
}

function renderStudy() {
  const session = ui.session;
  const card = currentCard();
  const phase = session.phase;
  const multi = card.typ === "mc" && card.richtig.length > 1;
  const typePill = session.mode === "mix" ? `<p class="pill">${TYP_LABEL[card.typ]}</p>` : "";
  let body = "";
  let actions = "";
  let banner = "";
  let actionClass = "study-actions single";

  if (card.typ === "karteikarte") {
    if (!phase.flipped) {
      body = `<p class="label">Frage</p><h2 class="frage">${esc(card.frage)}</h2>`;
      actions = `<button type="button" class="primary" data-action="flip">Umdrehen</button>`;
    } else {
      body = `<button type="button" class="text-btn" data-action="flip">Zur Frage</button>
        <p class="label">Antwort</p>
        <p class="antwort">${esc(card.antwort)}</p>`;
      actionClass = "study-actions";
      actions = `<button type="button" class="no" data-action="unknown">Wusste ich nicht</button>
        <button type="button" class="yes" data-action="known">Wusste ich</button>`;
    }
  } else if (card.typ === "mc") {
    const options = card.optionen.map((text, index) => {
      const picked = phase.picked.includes(index);
      const right = card.richtig.includes(index);
      let cls = "option";
      let mark = "";
      if (!phase.checked && picked) cls += " is-picked";
      if (phase.checked) {
        if (right && picked) {
          cls += " is-right";
          mark = "Richtig";
        } else if (!right && picked) {
          cls += " is-wrong";
          mark = "Falsch";
        } else if (right) {
          cls += " is-miss";
          mark = "Richtig, nicht gewählt";
        } else cls += " is-dim";
      }
      return `<button type="button" class="${cls}" data-action="pick" data-i="${index}" ${phase.checked ? "disabled" : ""}>
        <span class="letter">${"ABCDEFGH"[index] || index + 1}</span>
        <span class="otext">${esc(text)}${mark ? `<span class="mark">${mark}</span>` : ""}</span>
      </button>`;
    }).join("");
    if (phase.checked) {
      banner = `<p class="banner ${phase.correct ? "is-good" : "is-bad"}">${phase.correct ? "Richtig" : "Nicht ganz"}</p>`;
    }
    const hinweis = phase.checked
      ? ""
      : `<p class="hint">${multi ? "Mehrere Antworten können richtig sein." : "Eine Antwort ist richtig. Tippe sie an."}</p>`;
    const erklaerung = phase.checked
      ? `<div class="erklaerung"><h2>Erklärung</h2><p>${esc(card.antwort)}</p></div>`
      : "";
    body = `<p class="label">Frage</p><h2 class="frage">${esc(card.frage)}</h2>${hinweis}<div class="options">${options}</div>${erklaerung}`;
    if (phase.checked) {
      actions = `<button type="button" class="primary" data-action="next">Weiter</button>`;
    } else if (multi) {
      actions = `<button type="button" class="primary" data-action="grade-mc" ${phase.picked.length ? "" : "disabled"}>Antwort prüfen</button>`;
    }
  } else {
    const offen = renderOffen(card, phase);
    body = offen.body;
    actions = offen.actions;
    if (offen.banner) banner = offen.banner;
  }

  return `<div class="study">
    <header class="study-bar">
      <button type="button" class="back" data-action="back">Zurück</button>
      <div class="study-title">
        <strong>${MODE_LABEL[session.mode] || "Lernen"}</strong>
        <span>${session.index + 1} von ${session.cards.length}</span>
      </div>
      ${pips(card.id)}
    </header>
    ${banner ? `<div class="verdict">${banner}</div>` : ""}
    <div class="study-scroll">
      <article class="study-card">
        ${typePill}
        <p class="kicker">${esc(kursTitel({ id: card.kursId, name: card.kursName }))} · ${esc(card.teilName)}</p>
        <p class="thema">${esc(card.themaName)}</p>
        ${body}
        ${sourceLine(card)}
      </article>
    </div>
    ${actions ? `<div class="${actionClass}">${actions}</div>` : ""}
  </div>`;
}

function renderOffen(card, phase) {
  const kernpunkte = card.bewertung || [];
  const ticks = phase.ticks || [];
  const eigene = phase.offenText.trim() ? esc(phase.offenText) : "Du hast nichts eingetragen.";
  const checks = kernpunkte.map((punkt, index) => {
    return `<li><label class="check"><input class="tick" type="checkbox" data-i="${index}" ${ticks[index] ? "checked" : ""}><span>${esc(punkt)}</span></label></li>`;
  }).join("");
  const punkte = ticks.filter(Boolean).length;
  const laenge = phase.offenText.trim().length;
  const kiBereit = laenge >= 3 && laenge <= 4000;

  if (!phase.revealed) {
    const hinweis = laenge > 0 && laenge < 3
      ? `<p class="hint">Schreib mindestens 3 Zeichen, dann kann die KI prüfen.</p>`
      : `<p class="hint">Die KI prüft nur, wenn du auf den Knopf tippst. Vergleichen zeigt die Musterlösung ohne KI.</p>`;
    const wartet = phase.ki === "loading";
    const body = `<p class="label">Frage</p>
      <h2 class="frage">${esc(card.frage)}</h2>
      <label class="field">Deine Antwort
        <textarea id="offen-text" placeholder="Schreib hier deine Antwort …" ${wartet ? "disabled" : ""}>${esc(phase.offenText)}</textarea>
      </label>
      ${wartet ? `<p class="hint" aria-live="polite">Die KI liest deine Antwort. Das kann einen Moment dauern.</p>` : hinweis}`;
    const actions = wartet
      ? `<button type="button" class="primary" disabled>Wird geprüft …</button>`
      : `<button type="button" class="primary" data-action="ki" ${kiBereit ? "" : "disabled"}>${phase.ki === "error" ? "Nochmal versuchen" : "Mit KI prüfen"}</button>
         <button type="button" class="secondary" data-action="reveal">Vergleichen</button>`;
    const banner = phase.ki === "error" && phase.kiError
      ? `<p class="banner is-bad" id="ki-fehler">${esc(phase.kiError)}</p>`
      : "";
    return { body, actions, banner };
  }

  const ki = phase.kiResult;
  const kiBlock = ki ? `<div class="ki-score" id="ki-ergebnis">
      <span>KI-Einschätzung</span>
      <strong>${esc(ki.score)}</strong>
      <span>von 100</span>
    </div>
    <p class="ki-feedback">${esc(ki.feedback)}</p>
    ${ki.fehlt.length ? `<h2 class="checks-head">Das fehlt noch</h2><ul class="ki-fehlt">${ki.fehlt.map((punkt) => `<li>${esc(punkt)}</li>`).join("")}</ul>` : ""}` : "";
  const checkHint = ki
    ? "Die KI hat abgehakt, was sie erkannt hat. Du kannst das ändern."
    : "Hake ab, was du getroffen hast.";
  const kernBlock = `<h2 class="checks-head" id="kernpunkte">Kernpunkte</h2>
    <p class="hint">${checkHint} Ab ${Math.round(BESTANDEN_AB * 100)} % gilt die Karte als gewusst.</p>
    <ul class="checks">${checks}</ul>
    <p class="score" aria-live="polite">${punkte} von ${ticks.length} Punkten</p>`;
  const frageBlock = `<p class="label">Frage</p><h2 class="frage">${esc(card.frage)}</h2>`;
  const musterloesung = `<h2>Musterlösung</h2><p class="antwort">${esc(card.antwort)}</p>`;
  const eigeneBlock = `<h2 class="checks-head">Deine Antwort</h2><p class="user-answer">${eigene}</p>`;
  const body = ki
    ? `${kiBlock}${kernBlock}${frageBlock}${musterloesung}${eigeneBlock}`
    : `${frageBlock}${eigeneBlock}${musterloesung}${kernBlock}`;
  return {
    body,
    actions: `<button type="button" class="primary" data-action="next">Weiter</button>`,
    banner: "",
  };
}

function renderSummary() {
  const stats = ui.session.stats;
  const lines = [];
  if (stats.known) lines.push(`<p class="big">${stats.known} gewusst</p>`);
  if (stats.unknown) lines.push(`<p class="big">${stats.unknown} noch unsicher</p>`);
  if (!stats.known && !stats.unknown) lines.push(`<p class="big">Nichts gewertet</p>`);
  const points = stats.max
    ? `<p class="hint">${stats.punkte} von ${stats.max} Punkten bei offenen Fragen</p>`
    : "";
  return `<div class="screen summary">
    <h1>Geschafft</h1>
    ${lines.join("")}
    ${points}
    <div class="stack">
      <button type="button" class="primary" data-action="replay">Nochmal</button>
      <a class="secondary" href="#/">Zur Startseite</a>
    </div>
  </div>`;
}

function renderProgress() {
  const blocks = getKurse().map((kurs) => {
    const alle = getKarten().filter((card) => card.kursId === kurs.id);
    const gesamt = statsFor(alle);
    const teile = kurs.teile.map((teil) => {
      const teilKarten = alle.filter((card) => card.teilId === teil.id);
      const teilStats = statsFor(teilKarten);
      const themen = teil.themen.map((thema) => {
        const themaKarten = teilKarten.filter((card) => card.themaId === thema.id);
        const themaStats = statsFor(themaKarten);
        return `<li><span>${esc(thema.name)}</span><span>${formatPercent(themaStats.percent)} · ${themaStats.due} fällig</span></li>`;
      }).join("");
      return `<div class="part">
        <div class="row"><h3>${esc(teil.name)}</h3><strong>${formatPercent(teilStats.percent)}</strong></div>
        <p class="fine">${teilStats.seen} bearbeitet · ${teilStats.due} fällig · ${teilStats.mastered} sicher</p>
        <details>
          <summary>Themen</summary>
          <ul class="topic-list">${themen}</ul>
        </details>
      </div>`;
    }).join("");
    return `<section class="block">
      <div class="row"><h2>${esc(kursTitel(kurs))}</h2><strong>${formatPercent(gesamt.percent)}</strong></div>
      <span class="bar" aria-hidden="true"><span style="width:${barWidth(gesamt)}%"></span></span>
      <p class="fine">${gesamt.seen} bearbeitet · ${gesamt.due} fällig · ${gesamt.mastered} sicher in Box 5</p>
      ${teile}
    </section>`;
  }).join("");

  const tage = BOX_INTERVAL_DAYS.slice(1).join(", ");
  return shell(`<header class="hero">
      <h1>Fortschritt</h1>
      <p class="lede">Fünf Boxen. Richtig wandert eine Box weiter und kommt nach ${tage} Tagen wieder. Falsch landet in Box 1 und ist morgen wieder fällig. Sicher heißt Box 5.</p>
    </header>
    ${blocks}`);
}

function renderWeak() {
  const list = weakCards(getKarten());
  const rows = list.map((card) => {
    const record = getRecord(card.id);
    return `<li><button type="button" class="weak-row" data-action="weak-one" data-id="${esc(card.id)}">
      <span class="clamp">${esc(card.frage)}</span>
      <span class="weak-meta">${TYP_LABEL[card.typ]} · ${esc(card.teilName)} · Box ${record?.box || 1} · ${record?.wrong || 0}× falsch</span>
    </button></li>`;
  }).join("");
  const start = list.length
    ? `<button type="button" class="primary" data-action="weak-all">Diese Karten üben · ${cardsLabel(list.length)}</button>`
    : "";
  const empty = list.length
    ? ""
    : `<p class="lede">Noch keine schwachen Karten. Sobald du eine Karte falsch beantwortest, erscheint sie hier.</p>`;
  return shell(`<header class="hero">
      <h1>Schwache Karten</h1>
      ${empty}
    </header>
    ${start}
    <ul class="weak-list">${rows}</ul>`);
}

function renderSettings() {
  const status = ui.message ? `<p class="status" role="status">${esc(ui.message)}</p>` : "";
  const sync = syncStatus();
  const modal = ui.confirm ? `<div class="modal" role="dialog" aria-modal="true" aria-labelledby="reset-title">
      <div class="modal-card">
        <h2 id="reset-title">Fortschritt zurücksetzen?</h2>
        <p>Der Lernstand auf diesem Gerät wird gelöscht. Geräte mit demselben Sync-Code übernehmen das beim nächsten Abgleich.</p>
        <button type="button" class="secondary" data-action="reset-cancel">Abbrechen</button>
        <button type="button" class="danger" data-action="reset-confirm">Ja, zurücksetzen</button>
      </div>
    </div>` : "";
  return shell(`<header class="hero">
      <h1>Einstellungen</h1>
      <p class="lede">Kein Konto. Der Lernstand liegt auf diesem Gerät und wird über den Sync-Code abgeglichen.</p>
    </header>
    <section class="sync-box" id="sync">
      <h2 class="sec">Sync</h2>
      <p class="fine">Gleicher Stand auf iPhone und MacBook. Trag diesen Code auf dem anderen Gerät ein. Wer den Code kennt, kann den Stand laden.</p>
      <p class="sync-pill" data-sync-status data-state="${esc(sync.state)}" aria-live="polite">${esc(sync.label)}</p>
      <p class="sync-code" id="sync-code">${esc(ensureCode())}</p>
      <button type="button" class="secondary" data-action="copy-code">Code kopieren</button>
      <label class="field">Code von anderem Gerät eingeben
        <input id="sync-input" class="sync-input" type="text" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="Code einfügen">
      </label>
      <button type="button" class="primary" data-action="adopt-code">Code übernehmen</button>
      <p class="fine" id="sync-note"></p>
    </section>
    ${status}
    <div class="stack">
      <button type="button" class="primary" data-action="export">Fortschritt exportieren</button>
      <button type="button" class="secondary" data-action="import">Fortschritt importieren</button>
      <input id="import-file" class="file-input" type="file" accept="application/json,.json">
    </div>
    <p class="fine">Die Datei heißt lernapp-fortschritt.json. Beim Import wird der Stand auf diesem Gerät ersetzt.</p>
    <h2 class="sec">Was noch fehlt</h2>
    <p class="fine">Manche Folien waren leer oder nur ein Scan. Die kurze Liste zeigt, wozu es keine Karte gibt.</p>
    <p><a class="back-link" href="#/luecken">Was fehlt noch</a></p>
    <h2 class="sec">Auf dem iPhone</h2>
    <p class="fine">In Safari auf Teilen tippen und „Zum Home-Bildschirm“ wählen. Danach öffnet sich die App ohne Browserleiste und auch offline.</p>
    <h2 class="sec">Lernstand löschen</h2>
    <button type="button" class="danger" data-action="reset">Fortschritt zurücksetzen</button>
    ${modal}`);
}

function renderGaps() {
  const sections = lueckenAbschnitte.map((abschnitt) => {
    const text = abschnitt.text ? `<p>${esc(abschnitt.text)}</p>` : "";
    const punkte = abschnitt.punkte
      ? `<ul>${abschnitt.punkte.map((punkt) => `<li>${esc(punkt)}</li>`).join("")}</ul>`
      : "";
    return `<section><h2>${esc(abschnitt.titel)}</h2>${text}${punkte}</section>`;
  }).join("");
  return shell(`<article class="article">
    <a class="back-link" href="#/mehr">Zurück</a>
    <h1>Was fehlt noch</h1>
    <p class="fine">Stand ${esc(lueckenStand)}</p>
    ${sections}
  </article>`);
}

function renderError() {
  app.innerHTML = `<div class="screen">
    <h1>Lernapp</h1>
    <p>Der Fragenkatalog konnte nicht geladen werden. Prüfe die Verbindung und lade die Seite neu.</p>
    <button type="button" class="primary" data-action="reload">Neu laden</button>
  </div>`;
}

function render({ scroll = true } = {}) {
  if (ui.view === "study") app.innerHTML = renderStudy();
  else if (ui.view === "summary") app.innerHTML = renderSummary();
  else if (ui.view === "progress") app.innerHTML = renderProgress();
  else if (ui.view === "weak") app.innerHTML = renderWeak();
  else if (ui.view === "settings") app.innerHTML = renderSettings();
  else if (ui.view === "gaps") app.innerHTML = renderGaps();
  else app.innerHTML = renderHome();
  if (scroll) window.scrollTo(0, 0);
}

function applyRoute() {
  const raw = location.hash || "#/";
  const route = raw.slice(1) || "/";
  if ((route === "/lernen" || route === "/fertig") && !ui.session) {
    if (location.hash !== "#/") location.hash = "#/";
    else {
      ui.view = "home";
      render();
    }
    return;
  }
  const views = {
    "/": "home",
    "/stand": "progress",
    "/schwach": "weak",
    "/mehr": "settings",
    "/luecken": "gaps",
    "/lernen": "study",
    "/fertig": "summary",
  };
  ui.view = views[route] || "home";
  if (ui.view !== "settings") ui.confirm = false;
  render();
}

function registerSW() {
  if (!("serviceWorker" in navigator)) return;
  let hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (hadController) location.reload();
    hadController = true;
  });
  navigator.serviceWorker.register("./sw.js").catch(() => {});
}

app.addEventListener("click", async (event) => {
  const el = event.target.closest("[data-action]");
  if (!el || !app.contains(el)) return;
  const action = el.dataset.action;

  if (action === "reload") {
    location.reload();
    return;
  }
  if (action === "course") {
    if (ui.courseId !== el.dataset.id) {
      ui.courseId = el.dataset.id;
      ui.teilId = null;
      ui.themaId = null;
    }
    render({ scroll: false });
    document.getElementById("auswahl")?.scrollIntoView({ block: "nearest" });
    return;
  }
  if (action === "teil") {
    ui.teilId = el.dataset.id === "alle" ? null : el.dataset.id;
    ui.themaId = null;
    render({ scroll: false });
    return;
  }
  if (action === "mode") {
    ui.mode = el.dataset.id;
    render({ scroll: false });
    return;
  }
  if (action === "start") {
    startSession({
      courseId: ui.courseId,
      teilId: ui.teilId,
      themaId: ui.themaId,
      mode: ui.mode,
      dueOnly: el.dataset.due === "1",
    });
    return;
  }
  if (action === "mix-all") {
    startSession({
      courseId: null,
      teilId: null,
      themaId: null,
      mode: "mix",
      dueOnly: true,
      fallbackAll: true,
    });
    return;
  }
  if (action === "weak-all") {
    startSession({ weakOnly: true, mode: "mix" });
    return;
  }
  if (action === "weak-one") {
    const card = getKarte(el.dataset.id);
    if (card) startSession({ ids: [card.id], mode: card.typ });
    return;
  }
  if (action === "back") {
    ui.session?.phase?.abort?.();
    location.hash = "#/";
    return;
  }
  if (action === "flip") {
    ui.session.phase.flipped = !ui.session.phase.flipped;
    render();
    return;
  }
  if (action === "known" || action === "unknown") {
    if (ui.session.phase.committed) return;
    commit(action === "known");
    nextCard();
    return;
  }
  if (action === "pick") {
    const session = ui.session;
    if (!session || session.phase.checked) return;
    const index = Number(el.dataset.i);
    const multi = currentCard().richtig.length > 1;
    if (!multi) {
      session.phase.picked = [index];
      gradeMc();
      render();
      return;
    }
    const picked = new Set(session.phase.picked);
    if (picked.has(index)) picked.delete(index);
    else picked.add(index);
    session.phase.picked = [...picked];
    render();
    return;
  }
  if (action === "grade-mc") {
    if (!ui.session.phase.picked.length) return;
    gradeMc();
    render();
    return;
  }
  if (action === "reveal") {
    const phase = ui.session.phase;
    phase.abort?.();
    phase.ki = null;
    phase.kiResult = null;
    phase.kiError = "";
    phase.revealed = true;
    if (!phase.ticks.length) phase.ticks = (currentCard().bewertung || []).map(() => false);
    render();
    return;
  }
  if (action === "ki") {
    await pruefenMitKi();
    return;
  }
  if (action === "next") {
    if (ui.session.phase.committed && currentCard().typ !== "offen") {
      nextCard();
      return;
    }
    if (currentCard().typ === "offen" && ui.session.phase.committed) return;
    await finishOpenIfNeeded();
    nextCard();
    return;
  }
  if (action === "replay") {
    startSession({ ids: ui.session.replayIds, mode: ui.session.mode });
    return;
  }
  if (action === "copy-code") {
    const code = ensureCode();
    try {
      await navigator.clipboard.writeText(code);
      const note = document.querySelector("#sync-note");
      if (note) note.textContent = "Code kopiert.";
    } catch {
      const node = document.querySelector("#sync-code");
      if (node) {
        const range = document.createRange();
        range.selectNodeContents(node);
        const selection = getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
      }
      const note = document.querySelector("#sync-note");
      if (note) note.textContent = "Markier den Code und kopiere ihn.";
    }
    return;
  }
  if (action === "adopt-code") {
    const value = document.querySelector("#sync-input")?.value || "";
    const note = document.querySelector("#sync-note");
    try {
      await adoptCode(value);
      const state = syncStatus().state;
      ui.message = state === "synchronisiert"
        ? "Code übernommen. Der Lernstand ist abgeglichen."
        : state === "offline"
          ? "Code gespeichert. Abgleich folgt, sobald eine Verbindung da ist."
          : "Code gespeichert. Der Abgleich ist fehlgeschlagen.";
      render({ scroll: false });
    } catch (error) {
      if (note) {
        note.textContent = error?.code === "kurz"
          ? "Der Code ist zu kurz. Er braucht mindestens 20 Zeichen."
          : "Der Code konnte nicht übernommen werden.";
      }
    }
    return;
  }
  if (action === "export") {
    const blob = new Blob([exportProgress()], { type: "application/json" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = "lernapp-fortschritt.json";
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(link.href);
    ui.message = "Datei wird geladen.";
    render();
    return;
  }
  if (action === "import") {
    document.querySelector("#import-file")?.click();
    return;
  }
  if (action === "reset") {
    ui.confirm = true;
    render();
    return;
  }
  if (action === "reset-cancel") {
    ui.confirm = false;
    render();
    return;
  }
  if (action === "reset-confirm") {
    resetProgress();
    ui.confirm = false;
    ui.message = "Fortschritt wurde zurückgesetzt.";
    render();
  }
});

app.addEventListener("change", (event) => {
  if (event.target.id === "thema") {
    ui.themaId = event.target.value || null;
    render({ scroll: false });
    return;
  }
  if (event.target.classList?.contains("tick")) {
    const index = Number(event.target.dataset.i);
    ui.session.phase.ticks[index] = event.target.checked;
    const score = document.querySelector(".score");
    if (score) {
      const count = ui.session.phase.ticks.filter(Boolean).length;
      score.textContent = `${count} von ${ui.session.phase.ticks.length} Punkten`;
    }
    return;
  }
  if (event.target.id === "import-file") {
    const file = event.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const count = importProgress(String(reader.result));
        ui.message = `Fortschritt übernommen (${count} ${count === 1 ? "Karte" : "Karten"}).`;
      } catch {
        ui.message = "Diese Datei konnte nicht gelesen werden. Erwartet wird eine exportierte JSON-Datei.";
      }
      ui.confirm = false;
      render();
    };
    reader.readAsText(file);
  }
});

app.addEventListener("input", (event) => {
  if (event.target.id === "offen-text" && ui.session) {
    ui.session.phase.offenText = event.target.value;
    const button = document.querySelector("[data-action='ki']");
    if (button && ui.session.phase.ki !== "loading") {
      const length = event.target.value.trim().length;
      button.disabled = length < 3 || length > 4000;
    }
  }
});

app.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && event.target.id === "sync-input") {
    event.preventDefault();
    document.querySelector("[data-action='adopt-code']")?.click();
  }
});

async function init() {
  try {
    const data = await loadCatalog();
    setCatalog(data);
  } catch {
    renderError();
    registerSW();
    return;
  }
  setSyncUiHook(() => {
    if (ui.view === "study" || ui.view === "summary") return;
    const screen = document.querySelector(".screen");
    const top = screen ? screen.scrollTop : 0;
    const input = document.querySelector("#sync-input");
    const value = input ? input.value : null;
    render({ scroll: false });
    const again = document.querySelector(".screen");
    if (again) again.scrollTop = top;
    if (value != null) {
      const field = document.querySelector("#sync-input");
      if (field) field.value = value;
    }
  });
  startSync();
  window.addEventListener("hashchange", applyRoute);
  applyRoute();
  registerSW();
}

init();
