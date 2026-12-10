// The memory book: an old ring binder whose sheets turn as you scroll.
// Draws PenGPT handwriting and doodles, points arrows between things, and writes each page
// stroke by stroke when it comes into view.

const SVG_NS = "http://www.w3.org/2000/svg";
const HANDWRITING = window.HANDWRITING || {};
const DRAWINGS = window.DRAWINGS || {};
const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

// The book's own size, in its pixels (style.css draws it at this size; we scale it to fit).
const BOOK_W = 1120;
const BOOK_H = 760;
const SPINE_X = 560;
const TAB_ROOM = 48;          // the tabs stick out past the pages

// Scrolling
const SCROLL_PER_SHEET = 1.0;  // screen heights of scrolling to turn one sheet (desktop)
const SCROLL_PER_SHEET_PHONE = 1.6;

// Writing speed
const PEN_SPEED = 0.6;       // book pixels per millisecond while the pen is down
const PEN_LIFT_MS = 40;
const ITEM_PAUSE_MS = 180;
const MIN_STROKE_MS = 30;
const PAGE_MAX_MS = 6000;    // a busy page writes faster so it never takes longer than this
const START_DELAY_MS = 250;

// Line widths for doodles and arrows, in book pixels
const DOODLE_STROKE_PX = 2.4;
const ARROW_STROKE_PX = 2.2;
const ARROW_GAP_PX = 8;
const ARROW_MIN_PX = 70;

const TAB_COLORS = ["#e9b9b4", "#b9d3c6", "#f0d79a", "#c4c8e6", "#e8c3d8", "#cfe0a8"];

const scroller = document.getElementById("scroller");
const book = document.getElementById("book");
const hint = document.querySelector(".hint");
const rings = book.querySelector(".rings");
const leaves = [...book.querySelectorAll(".leaf")];
const turnable = leaves.length - 1; // the last sheet stays put

// ---------- Building the SVGs ----------

function svg(width, height) {
  const el = document.createElementNS(SVG_NS, "svg");
  el.setAttribute("viewBox", `0 0 ${width} ${height}`);
  el.setAttribute("aria-hidden", "true");
  return el;
}

function addPaths(parent, dList, hidden = !reduceMotion) {
  return dList.map((d) => {
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", d);
    if (hidden) path.style.opacity = 0; // shown when its page is written
    parent.append(path);
    return path;
  });
}

function parsePath(d) {
  return d.slice(1).split(" L").map((pair) => pair.split(" ").map(Number));
}

function missing(el, kind, name) {
  el.textContent = `[no ${kind} "${name}": add it to tools/content.json]`;
  el.style.cssText += "font: 12px monospace; color: #b00;";
  return [];
}

// Handwriting: one SVG per line, sized in em so the font-size sets the handwriting size.
function renderHandwriting(el, hidden) {
  const data = HANDWRITING[el.dataset.hw];
  if (!data) return missing(el, "text", el.dataset.hw);

  const label = document.createElement("span");
  label.className = "visually-hidden";
  label.textContent = data.text;
  const lines = document.createElement("span");
  lines.className = "hw-lines";
  el.append(label, lines);

  return data.lines.flatMap((line) => {
    const lineSvg = svg(line.width, line.height);
    lineSvg.style.width = `${line.width / 100}em`;
    lines.append(lineSvg);
    return addPaths(lineSvg, line.paths, hidden).map((path) => ({ path, owner: lineSvg }));
  });
}

function renderDoodle(el) {
  const data = DRAWINGS[el.dataset.draw];
  if (!data) return missing(el, "drawing", el.dataset.draw);
  const doodleSvg = svg(data.width, data.height);
  el.append(doodleSvg);
  return addPaths(doodleSvg, data.paths).map((path) => ({ path, owner: doodleSvg }));
}

// ---------- Arrows ----------
// The PenGPT arrow is turned and stretched so its tail sits by one item and its head by another.
// Positions come from the layout (offsetLeft/Top), which page turning doesn't affect.

function boxIn(face, el) {
  const target = el.querySelector(".hw-lines") || el;
  let x = 0, y = 0;
  for (let node = target; node && node !== face; node = node.offsetParent) {
    x += node.offsetLeft;
    y += node.offsetTop;
  }
  return { x, y, w: target.offsetWidth, h: target.offsetHeight };
}

function edgePoint(box, target, gap) {
  const cx = box.x + box.w / 2;
  const cy = box.y + box.h / 2;
  const dx = target.x - cx;
  const dy = target.y - cy;
  const len = Math.hypot(dx, dy) || 1;
  const t = Math.min(dx ? box.w / 2 / Math.abs(dx) : Infinity, dy ? box.h / 2 / Math.abs(dy) : Infinity);
  return { x: cx + dx * t + (dx / len) * gap, y: cy + dy * t + (dy / len) * gap };
}

const centre = (box) => ({ x: box.x + box.w / 2, y: box.y + box.h / 2 });

function arrowPaths(face, note) {
  const data = DRAWINGS[note.dataset.draw];
  const from = document.getElementById(note.dataset.from);
  const to = document.getElementById(note.dataset.to);
  if (!data || !data.tail || !from || !to) {
    console.warn("arrow skipped: check data-from, data-to and data-draw", note);
    return [];
  }
  const fromBox = boxIn(face, from);
  const toBox = boxIn(face, to);
  const a = edgePoint(fromBox, centre(toBox), ARROW_GAP_PX);
  const b = edgePoint(toBox, centre(fromBox), ARROW_GAP_PX);

  // Close or overlapping boxes: point a minimum length straight towards the target.
  const dirX = centre(toBox).x - centre(fromBox).x;
  const dirY = centre(toBox).y - centre(fromBox).y;
  const dirLen = Math.hypot(dirX, dirY) || 1;
  if (((b.x - a.x) * dirX + (b.y - a.y) * dirY) / dirLen < ARROW_MIN_PX) {
    b.x = a.x + (dirX / dirLen) * ARROW_MIN_PX;
    b.y = a.y + (dirY / dirLen) * ARROW_MIN_PX;
  }

  const [tx, ty] = data.tail;
  const [hx, hy] = data.head;
  const drawnAngle = Math.atan2(hy - ty, hx - tx);
  const wantedAngle = Math.atan2(b.y - a.y, b.x - a.x);
  const wantedLength = Math.hypot(b.x - a.x, b.y - a.y);
  const along = wantedLength / Math.hypot(hx - tx, hy - ty);
  // Long arrows stretch lengthwise more than sideways, so their heads don't balloon.
  const across = along * Math.min(1, Math.sqrt(150 / wantedLength)) * ("flip" in note.dataset ? -1 : 1);

  const cosD = Math.cos(-drawnAngle), sinD = Math.sin(-drawnAngle);
  const cosW = Math.cos(wantedAngle), sinW = Math.sin(wantedAngle);
  const place = ([x, y]) => {
    const u = ((x - tx) * cosD - (y - ty) * sinD) * along;
    const v = ((x - tx) * sinD + (y - ty) * cosD) * across;
    return [a.x + u * cosW - v * sinW, a.y + u * sinW + v * cosW];
  };
  return data.paths.map((d) =>
    "M" + parsePath(d).map(place).map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join(" L")
  );
}

// ---------- Pages ----------

const faces = [...book.querySelectorAll(".face")];
const faceState = new Map(); // face -> { strokes, written }

function buildFace(face) {
  const overlay = svg(face.offsetWidth, face.offsetHeight);
  overlay.classList.add("arrows");
  face.append(overlay);

  const strokes = [];
  const endItem = () => strokes.length && (strokes.at(-1).itemEnd = true);
  for (const el of face.children) {
    if (el.matches(".hw")) strokes.push(...renderHandwriting(el));
    el.querySelectorAll(".hw").forEach((c) => strokes.push(...renderHandwriting(c)));
    if (el.matches(".doodle")) strokes.push(...renderDoodle(el));
    endItem();
  }

  // Arrows, once everything they point between is laid out.
  for (const note of face.querySelectorAll(".arrow")) {
    const group = document.createElementNS(SVG_NS, "g");
    if (note.classList.contains("ink-red")) group.classList.add("ink-red");
    group.style.strokeWidth = ARROW_STROKE_PX;
    overlay.append(group);
    const paths = addPaths(group, arrowPaths(face, note)).map((path) => ({ path, owner: null }));
    // Write each arrow right after the note it starts from.
    const fromId = note.dataset.from;
    const at = strokes.findLastIndex((s) => s.path.closest(`#${CSS.escape(fromId)}`));
    strokes.splice(at + 1, 0, ...paths);
    if (paths.length) paths.at(-1).itemEnd = true;
  }

  face.querySelectorAll(".doodle svg").forEach((s) => {
    const [, , w, h] = s.getAttribute("viewBox").split(" ").map(Number);
    const scale = Math.min(s.clientWidth / w, s.clientHeight / h) || 1;
    s.style.strokeWidth = DOODLE_STROKE_PX / scale;
  });

  faceState.set(face, { strokes, written: false });
}

// Book pixels per SVG unit, so every stroke writes at the same pen speed.
function strokeScale({ owner }) {
  if (!owner) return 1; // arrows are drawn in book pixels
  const [, , w, h] = owner.getAttribute("viewBox").split(" ").map(Number);
  return Math.min(owner.clientWidth / w, owner.clientHeight / h) || 1;
}

const easeInOut = (t) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);

function writeFace(face, instantly = false) {
  const state = faceState.get(face);
  if (!state || state.written) return;
  state.written = true;
  const items = state.strokes;

  if (reduceMotion || instantly) {
    items.forEach(({ path }) => (path.style.opacity = 1));
    return;
  }

  let time = START_DELAY_MS;
  const timeline = items.map((item) => {
    const length = item.path.getTotalLength();
    const duration = Math.max((length * strokeScale(item)) / PEN_SPEED, MIN_STROKE_MS);
    const entry = { path: item.path, length, start: time, duration };
    time += duration + (item.itemEnd ? ITEM_PAUSE_MS : PEN_LIFT_MS);
    return entry;
  });
  const speedUp = Math.max(1, (time - START_DELAY_MS) / PAGE_MAX_MS);
  timeline.forEach((s) => {
    s.start = START_DELAY_MS + (s.start - START_DELAY_MS) / speedUp;
    s.duration /= speedUp;
    s.path.style.strokeDasharray = `${s.length} ${s.length}`;
    s.path.style.strokeDashoffset = s.length;
  });

  let startTime = null;
  let next = 0;
  const tick = (now) => {
    startTime ??= now;
    const elapsed = now - startTime;
    for (let i = next; i < timeline.length && timeline[i].start <= elapsed; i++) {
      const { path, length, start, duration } = timeline[i];
      const progress = Math.min((elapsed - start) / duration, 1);
      path.style.opacity = 1;
      path.style.strokeDashoffset = length * (1 - easeInOut(progress));
      if (progress === 1 && i === next) next++;
    }
    if (next < timeline.length) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

// ---------- Bookmark tabs ----------

function addTabs() {
  let n = 0;
  leaves.forEach((leaf, index) => {
    if (!leaf.dataset.tab) return;
    const top = 60 + n * 104;
    const color = TAB_COLORS[n % TAB_COLORS.length];
    n++;
    for (const face of leaf.querySelectorAll(".face")) {
      const tab = document.createElement("button");
      tab.type = "button";
      tab.className = "tab";
      tab.style.setProperty("--tab-top", `${top}px`);
      tab.style.setProperty("--tab-color", color);
      const label = document.createElement("span");
      label.className = "hw";
      label.dataset.hw = leaf.dataset.tab;
      tab.append(label);
      renderHandwriting(label, false); // tabs are already written
      tab.setAttribute("aria-label", `Go to ${HANDWRITING[leaf.dataset.tab]?.text || "section"}`);
      tab.addEventListener("click", () => goToSheet(index));
      face.append(tab);
    }
  });
}

// ---------- Turning the pages ----------

let phone = false;
let sheetPx = 0;    // scroll distance per sheet
let scale = 1;

const clamp01 = (t) => Math.min(Math.max(t, 0), 1);
const lerp = (a, b, t) => a + (b - a) * t;
const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

// How far each sheet has turned (0 = flat on the right, 1 = flat on the left) at scroll progress p,
// and which part of the book to centre on screen.
function turnState(p) {
  const turns = leaves.map((_, i) => {
    if (i >= turnable) return 0;
    const s = p - i;
    return phone ? ease(clamp01((s - 0.05) / 0.4)) : ease(clamp01((s - 0.15) / 0.7));
  });

  let focusX;
  if (!phone) {
    // Closed: centre the cover. Open: centre the spread.
    focusX = lerp(SPINE_X + 280, SPINE_X, turns[0]);
  } else {
    // One page at a time: follow the turning sheet to the left page, then move on to the right page.
    const i = Math.min(Math.floor(p), turnable - 1);
    const s = p - i;
    const toLeft = turns[i];
    const backRight = ease(clamp01((s - 0.62) / 0.33));
    focusX = lerp(lerp(SPINE_X + 280, SPINE_X - 280, toLeft), SPINE_X + 280, backRight);
  }
  return { turns, focusX };
}

// Scroll progress where a sheet has just finished turning (where its tab jumps to).
const settledAt = (index) => (phone ? index + 0.55 : index + 1);

function progress() {
  return Math.min(Math.max(window.scrollY / sheetPx, 0), turnable);
}

function render() {
  const p = progress();
  const { turns, focusX } = turnState(p);

  leaves.forEach((leaf, i) => {
    const t = turns[i];
    leaf.style.transform = `rotateY(${(-180 * t).toFixed(2)}deg)`;
    // Unturned sheets: the first on top. Turned sheets: the last turned on top. Turning: above all.
    leaf.style.zIndex = t > 0 && t < 1 ? 500 : t >= 1 ? 100 + i : 100 + (leaves.length - i);
    leaf.style.setProperty("--shade", (Math.sin(t * Math.PI) * 0.7).toFixed(3));
  });

  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const tx = vw / 2 - focusX * scale;
  const ty = Math.max((vh - BOOK_H * scale) / 2 - (phone ? 0 : 10), 8);
  book.style.transform = `translate(${tx.toFixed(1)}px, ${ty.toFixed(1)}px) scale(${scale.toFixed(4)})`;
  hint.style.setProperty("--hint", clamp01(1 - p * 4).toFixed(2));
  // The rings are inside the binder: hidden while it's shut, showing as the cover opens.
  rings.style.opacity = clamp01((turns[0] - 0.2) / 0.3).toFixed(2);

  // Write a page once it's half revealed (and, on phones, being looked at). A page that gets
  // covered again before that, like when jumping with a tab, is filled in at once instead.
  leaves.forEach((leaf, i) => {
    const front = leaf.querySelector(".face.front");
    const back = leaf.querySelector(".face.back");
    const looking = (x) => !phone || Math.abs(focusX - x) < 140;
    const frontRevealed = (i === 0 || turns[i - 1] > 0.5) && turns[i] < 0.5;
    const backRevealed = turns[i] > 0.5 && (i + 1 >= leaves.length || turns[i + 1] < 0.5);
    if (frontRevealed && looking(SPINE_X + 280)) writeFace(front);
    if (backRevealed && looking(SPINE_X - 280)) writeFace(back);
    if (turns[i] >= 1) writeFace(front, true);
    if (i + 1 < leaves.length && turns[i + 1] >= 1) writeFace(back, true);
  });
}

function measure() {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  phone = vw < 760 && vw < vh;
  scale = phone
    ? Math.min((vw - 20) / (BOOK_W / 2 + TAB_ROOM), (vh - 70) / (BOOK_H + 60))
    : Math.min((vw - 40) / (BOOK_W + 2 * TAB_ROOM), (vh - 90) / (BOOK_H + 60));
  sheetPx = vh * (phone ? SCROLL_PER_SHEET_PHONE : SCROLL_PER_SHEET);
  scroller.style.height = `${turnable * sheetPx + vh}px`;

  // Gentle snapping to the moments when a page lies flat.
  scroller.querySelectorAll(".snap").forEach((s) => s.remove());
  const stops = [0];
  for (let i = 0; i < turnable; i++) stops.push(settledAt(i), ...(phone ? [i + 1] : []));
  for (const stop of new Set(stops)) {
    const marker = document.createElement("div");
    marker.className = "snap";
    marker.style.top = `${stop * sheetPx}px`;
    scroller.append(marker);
  }
}

function goToSheet(index) {
  window.scrollTo({ top: settledAt(index) * sheetPx, behavior: reduceMotion ? "auto" : "smooth" });
}

// ---------- Start ----------

faces.forEach(buildFace);
addTabs();
renderHandwriting(hint, false);
measure();
render();

let queued = false;
window.addEventListener("scroll", () => {
  if (queued) return;
  queued = true;
  requestAnimationFrame(() => {
    queued = false;
    render();
  });
}, { passive: true });

window.addEventListener("resize", () => {
  const p = progress();
  measure();
  window.scrollTo(0, p * sheetPx); // stay on the same page
  render();
});
