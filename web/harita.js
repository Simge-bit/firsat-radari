"use strict";

/* Dünya haritası: ülkeler seçilen ölçüye göre beş basamakta boyanır.
   Ana sayfa, rapor ve PDF kapağı aynı çizimi kullanır. Veri web/dunya.json (tools/dunya.py). */

const MAP_HOME = "TR";
const MAP_STEPS = 5;
// Haritada gösterilebilen ölçüler; anahtarlar rapor tablosunun sütunlarıyla aynıdır.
const MEASURES = {
  score: { label: "Fırsat skoru", text: (value) => num(value, 0) },
  imports: { label: "İthalat", text: (value) => million(value) },
  G_raw: { label: "Yıllık büyüme", text: (value) => pct(value) },
  tr_share: { label: "Türkiye'nin payı", text: (value) => pct(value) },
};

let world = null, worldRequest = null;

function loadWorld() {
  worldRequest = worldRequest || fetch("/static/dunya.json?v=3").then((response) => {
    if (!response.ok) throw new Error("harita");
    return response.json();
  }).then((data) => { world = data; return data; }).catch((error) => { worldRequest = null; throw error; });
  return worldRequest;
}

// Ülkeleri ölçünün büyüklüğüne göre eşit sayıda beş basamağa ayırır: { step: Map(kod -> 0..4), starts: [alt sınırlar] }
function classify(rows, key) {
  const usable = rows.filter((row) => !row.blocked && Number.isFinite(row[key])).sort((a, b) => a[key] - b[key]);
  const step = new Map(), starts = [];
  usable.forEach((row, index) => {
    const place = Math.floor(index * MAP_STEPS / usable.length);
    step.set(row.code, place);
    if (starts[place] === undefined) starts[place] = row[key];
  });
  return { step, starts };
}

// Boş haritayı kurar. Boyama Türkiye'den dışarı doğru yayılsın diye her ülkeye uzaklığı kadar gecikme verilir.
function mountMap(box) {
  const [homeX, homeY] = world.merkez[MAP_HOME];
  const delay = (iso2) => {
    const [x, y] = world.merkez[iso2];
    return `--d:${Math.round(Math.hypot(x - homeX, y - homeY) * 1.7)}ms`;
  };
  const shapes = Object.entries(world.ulkeler).map(([iso2, path]) =>
    `<path class="land${iso2 === MAP_HOME ? " mine" : ""}" data-iso="${iso2}" style="${delay(iso2)}" d="${path}"/>`).join("");
  const dots = world.kucuk.map((iso2) => `<circle class="land small" data-iso="${iso2}" style="${delay(iso2)}" cx="${world.merkez[iso2][0]}" cy="${world.merkez[iso2][1]}" r="2.6"/>`).join("");
  box.innerHTML = `<svg viewBox="${world.x} 0 ${world.w} ${world.h}" role="img" aria-label="Dünya haritası"><path class="land" d="${world.diger}"/>${shapes}${dots}</svg>
    <div class="legend"></div>`;
}

function paintMap(box, rows, key) {
  if (!world) return;
  if (!box.querySelector("svg")) {
    mountMap(box);
    void box.offsetWidth;                       // boş hali bir kez çizilsin ki ilk boyama da hareketli olsun
  }
  const measure = MEASURES[key], { step, starts } = classify(rows, key);
  const byIso = new Map(rows.map((row) => [row.iso2, row]));
  box.querySelectorAll(".land[data-iso]").forEach((land) => {
    const row = byIso.get(land.dataset.iso);
    for (let i = 0; i < MAP_STEPS; i++) land.classList.toggle("k" + i, Boolean(row) && step.get(row.code) === i);
    land.classList.toggle("listed", Boolean(row));
    if (row) land.dataset.tip = row.blocked ? `${nameOf(row)}, ticaret durdu` : `${nameOf(row)}, ${measure.label.toLocaleLowerCase("tr-TR")} ${measure.text(row[key])}`;
    else if (land.dataset.iso === MAP_HOME) land.dataset.tip = "Türkiye";
    else delete land.dataset.tip;
  });
  box.querySelector("svg").setAttribute("aria-label", `Ülkelerin ${measure.label.toLocaleLowerCase("tr-TR")} ölçüsüne göre boyandığı dünya haritası`);
  box.querySelector(".legend").innerHTML = `<b>${measure.label}</b>
    <ol>${starts.map((start, index) => `<li><i class="k${index}"></i>${esc(measure.text(start))}${index === starts.length - 1 ? "+" : ""}</li>`).join("")}</ol>
    <span class="key"><i class="mine"></i>Türkiye</span><span class="key"><i></i>Listede yok</span>`;
}

// Haritada seçili ülkenin çevresi çizilir; çizgi komşuların altında kalmasın diye öğe en üste taşınır.
function markMap(box, iso2) {
  box.querySelectorAll(".land.chosen").forEach((land) => land.classList.remove("chosen"));
  const land = iso2 && box.querySelector(`.land[data-iso="${iso2}"]`);
  if (!land) return;
  land.classList.add("chosen");
  land.parentNode.appendChild(land);
}
