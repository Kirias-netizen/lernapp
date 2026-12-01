const KEY = "lernapp.fortschritt.v1";
const DAY = 24 * 60 * 60 * 1000;

// Box 1 kommt morgen wieder, danach 2, 4, 8 und 16 Tage.
export const BOX_INTERVAL_DAYS = [0, 1, 2, 4, 8, 16];

let state = read();

function empty() {
  return { version: 1, cards: {} };
}

function read() {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return empty();
    const data = JSON.parse(raw);
    if (!data || typeof data.cards !== "object" || data.cards === null || Array.isArray(data.cards)) {
      return empty();
    }
    return { version: 1, cards: data.cards };
  } catch {
    return empty();
  }
}

function write() {
  localStorage.setItem(KEY, JSON.stringify({ version: 1, cards: state.cards }));
}

export function getRecord(id) {
  return state.cards[id] || null;
}

export function isDue(id, now = Date.now()) {
  const record = state.cards[id];
  if (!record || !record.box) return true;
  return record.due <= now;
}

export function isWeak(id) {
  const record = state.cards[id];
  if (!record || !record.seen) return false;
  return record.last === "unknown" || (record.wrong > 0 && record.box <= 2);
}

export function recordAnswer(id, knew, now = Date.now()) {
  const prev = state.cards[id] || {
    box: 0,
    due: 0,
    seen: 0,
    correct: 0,
    wrong: 0,
    last: null,
    lastAt: 0,
  };
  const next = {
    ...prev,
    seen: (prev.seen || 0) + 1,
    lastAt: now,
  };
  if (knew) {
    next.correct = (prev.correct || 0) + 1;
    next.last = "known";
    next.box = Math.min(5, (prev.box || 0) + 1);
  } else {
    next.wrong = (prev.wrong || 0) + 1;
    next.last = "unknown";
    next.box = 1;
  }
  next.due = now + BOX_INTERVAL_DAYS[next.box] * DAY;
  state.cards[id] = next;
  write();
  return next;
}

export function statsFor(cards, now = Date.now()) {
  let seen = 0;
  let due = 0;
  let sum = 0;
  let weak = 0;
  let mastered = 0;
  for (const card of cards) {
    const record = state.cards[card.id];
    const box = record?.box || 0;
    sum += box;
    if (record?.seen) seen += 1;
    if (!record || !record.box || record.due <= now) due += 1;
    if (box === 5) mastered += 1;
    if (isWeak(card.id)) weak += 1;
  }
  const total = cards.length;
  const percent = total ? (sum / (5 * total)) * 100 : 0;
  return { total, seen, due, sum, weak, mastered, percent };
}

export function weakCards(cards) {
  return cards
    .filter((card) => isWeak(card.id))
    .sort((a, b) => {
      const left = state.cards[a.id];
      const right = state.cards[b.id];
      return (right.wrong || 0) - (left.wrong || 0) || (right.lastAt || 0) - (left.lastAt || 0);
    });
}

export function exportProgress() {
  return JSON.stringify(
    {
      app: "lernapp-bbw",
      version: 1,
      exportedAt: new Date().toISOString(),
      cards: state.cards,
    },
    null,
    2,
  );
}

export function importProgress(text) {
  const data = JSON.parse(text);
  if (!data || typeof data.cards !== "object" || data.cards === null || Array.isArray(data.cards)) {
    throw new Error("format");
  }
  const cards = {};
  for (const [id, record] of Object.entries(data.cards)) {
    if (!record || typeof record !== "object") continue;
    const box = Math.max(0, Math.min(5, Number(record.box) || 0));
    const last = record.last === "known" || record.last === "unknown" ? record.last : null;
    cards[id] = {
      box,
      due: Number(record.due) || 0,
      seen: Number(record.seen) || 0,
      correct: Number(record.correct) || 0,
      wrong: Number(record.wrong) || 0,
      last,
      lastAt: Number(record.lastAt) || 0,
    };
  }
  state = { version: 1, cards };
  write();
  return Object.keys(cards).length;
}

export function resetProgress() {
  state = empty();
  write();
}
