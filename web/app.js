"use strict";

const regionNames = new Intl.DisplayNames(["tr"], { type: "region" });
const FACTORS = { L: "Türkiye'ye yakınlık", H: "Türkiye için boşluk", A: "Pazar büyüklüğü", T: "Gümrük vergisi", F: "Pazarın parçalılığı", G: "Talep büyümesi" };
const REASONS = {
  G: "talep hızlı büyüyor", A: "pazar büyük", T: "gümrük vergisi düşük", L: "ülke Türkiye'ye yakın",
  H: "Türkiye'nin payını artırabileceği alan geniş", F: "pazar tek bir tedarikçiye bağlı değil",
};
const VISIBLE_ROWS = 20;
const TITLE = document.title;

const $ = (id) => document.getElementById(id);
const esc = (text) => String(text).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const num = (value, digits = 1) => value.toLocaleString("tr-TR", { maximumFractionDigits: digits, minimumFractionDigits: digits });
const pct = (share) => (share < 0 ? "-%" : "%") + num(Math.abs(share) * 100);
const million = (usd) => (usd >= 1e9 ? num(usd / 1e9, 2) + " mr $" : num(usd / 1e6) + " mn $");
const dotted = (hs6) => hs6.slice(0, 4) + "." + hs6.slice(4);
const shorten = (text, max = 90) => (text.length > max ? text.slice(0, max).trimEnd() + "…" : text);

// Tarife yolundan okunur bir başlık ve alt satır çıkarır. Yolun ilk halkası pozisyon başlığıdır.
// Alt halkalar "Diğerleri" gibi tek başına anlamsızsa başlık pozisyondan, değilse ürünün kendi adından gelir.
function productLabels(path) {
  const heading = path[0].split(" (")[0], rest = path.slice(1).join(" › ");
  if (path.length === 1) return { title: path[0], sub: "" };
  if (path.length === 2) return { title: heading + " › " + path[1], sub: "" };
  return path.slice(1).some((part) => /^Diğer/.test(part)) ? { title: heading, sub: rest } : { title: rest, sub: path[0] };
}

// Comtrade'in ülke olmayan kalemleri: ISO kodu yok, adları elle çevrilir.
const SPECIAL_AREAS = {
  "Other Asia, nes": "Diğer Asya (belirtilmemiş)", "Areas, nes": "Belirtilmemiş bölgeler",
  "Bunkers": "Gemi ve uçak ikmali", "Free Zones": "Serbest bölgeler", "Special Categories": "Özel kategoriler",
};

function countryName(iso2, fallback) {
  try {
    if (/^[A-Z]{2}$/.test(iso2 || "")) return regionNames.of(iso2);
  } catch (error) { /* bilinmeyen kod */ }
  return SPECIAL_AREAS[fallback] || fallback;
}

const nameOf = (row) => countryName(row.iso2, row.country);
const isoTag = (iso2) => `<span class="iso">${/^[A-Z]{2}$/.test(iso2 || "") ? iso2 : ""}</span>`;
const confidenceLabel = (kappa) => (kappa >= 0.7 ? "Yüksek" : "Orta");
// Yön hem renkle hem okla gösterilir.
const growthCell = (g) => `<span class="${g >= 0 ? "up" : "down"}">${g >= 0 ? "+" : "-"}${esc(pct(Math.abs(g)))}</span>`;
// Skor çubuğu, ülkenin haritadaki rengiyle aynı basamakta boyanır.
const scoreCell = (score, step) => `<span class="score">${num(score, 0)}<i><b class="k${step}" style="width:${score}%"></b></i></span>`;
// İthal ettiği ürünün en az yarısı kadarını ihraç eden ülke: üretici ya da aktarma merkezi. Rozet yalnızca
// ihracatı ithalatını yakalayan (net ihracatçı) ülkelerde gösterilir; arası yalnızca değerlendirmede anılır.
const isHub = (row) => row.reexport >= 0.5;
const isNetExporter = (row) => row.reexport >= 0.999;

// İlk üç pazarın tek cümlelik gerekçesi: en güçlü iki faktör.
// Pazarın öne çıkma nedeni, cümle içinde kullanılacak biçimde (küçük harfle başlar, noktasız).
function whyClause(row) {
  const ranked = Object.keys(REASONS).filter((key) => key in row.z).sort((a, b) => row.z[b] - row.z[a]);
  const strong = ranked.filter((key) => row.z[key] >= 0.6).slice(0, 2);
  return (strong.length ? strong : ranked.slice(0, 1)).map((key) => REASONS[key]).join(" ve ");
}

function whyText(row) {
  const text = whyClause(row);
  return text.charAt(0).toLocaleUpperCase("tr-TR") + text.slice(1) + ".";
}

/* ---------- Oturum ---------- */

// Oturum sunucunun imzaladığı bir belirteçte durur; tarayıcı yalnızca saklar. Raporlar herkese açıktır, PDF indirmek üyelik ister.
const SIGNED_OUT = { email: "", token: "", ad: "", firma: "", sifre_var: false };
const access = { ...SIGNED_OUT };
const adopt = (session) => Object.keys(SIGNED_OUT).forEach((key) => { access[key] = session[key] ?? SIGNED_OUT[key]; });
try {
  adopt(JSON.parse(localStorage.getItem("fr-erisim")) || {});
} catch (error) { /* depolama kapalıysa oturumsuz devam */ }
if (!access.token) adopt(SIGNED_OUT);          // belirteçsiz eski kayıt geçersizdir

function saveAccess() {
  try { localStorage.setItem("fr-erisim", JSON.stringify(access)); } catch (error) { /* yalnızca bu oturumda geçerli olur */ }
  renderAccount();
}

function renderAccount() {
  $("account").textContent = access.ad || access.email || "Giriş yap";
  $("account").title = access.email ? "Hesabım" : "";
  $("plan").hidden = Boolean(access.email);
}

/* ---------- Rapor ---------- */

let current = null;                       // ekrandaki rapor
let wanted = "";                          // ana sayfadaki haritada tıklanan ülke; rapor o ülke seçili açılır
let sort = { key: "score", dir: -1 };
let showAll = false;
let selected = null;                      // sağ panelde detayı gösterilen ülke kodu

function trendChart(row) {
  const width = 368, height = 150, top = 20, bottom = 22, slot = width / row.series.length, barWidth = 38;
  const max = Math.max(...row.series.map(([, value]) => value || 0));
  const plot = height - top - bottom;
  let marks = "";
  row.series.forEach(([year, value], index) => {
    const centre = slot * index + slot / 2, last = index === row.series.length - 1;
    marks += `<text x="${centre}" y="${height - 6}" text-anchor="middle">${year}</text>`;
    if (!value) {
      marks += `<text x="${centre}" y="${height - bottom - 6}" text-anchor="middle">veri yok</text>`;
      return;
    }
    const h = Math.max(2, plot * value / max), x = centre - barWidth / 2, y = top + plot - h, r = Math.min(3, h);
    marks += `<path class="bar${last ? " last" : ""}" data-tip="${year}: ${esc(million(value))}" d="M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + barWidth - r}Q${x + barWidth},${y} ${x + barWidth},${y + r}V${y + h}Z"/>`;
    if (last) marks += `<text x="${centre}" y="${y - 6}" text-anchor="middle">${esc(num(value / 1e6))}</text>`;
  });
  return `<svg viewBox="0 0 ${width} ${height}" width="100%" role="img" aria-label="Yıllara göre ithalat">
    ${marks}<line class="axis" x1="0" x2="${width}" y1="${height - bottom}" y2="${height - bottom}"/></svg>`;
}

function hbar(label, share, text, cls = "") {
  return `<div class="hbar ${cls}" data-tip="${esc(label)}: ${esc(text)}"><span>${esc(label)}</span><i><b style="width:${Math.min(100, share * 100)}%"></b></i><em>${esc(text)}</em></div>`;
}

// Ülke detayının pazara giriş ve vergi parçaları: { limits, duty, entry }. Hangi sekmede duracaklarına renderDetail karar verir.
function entryParts(row) {
  const link = requirementsLink(row, current.hs6);
  const offices = row.offices.length
    ? `<ul class="contacts">${row.offices.map((office) => `<li><span>${esc(office.sehir)}</span><a href="mailto:${esc(office.eposta)}">${esc(office.eposta)}</a></li>`).join("")}</ul>
       <a class="ghost wide" href="${esc(importerRequestLink(row.offices[0], row, current))}">İthalatçı listesi iste</a>
       <div class="sub">Düğmeye bastığında hazır bir e-posta açılır. Bu e-postayla müşavirlikten ürününü ithal eden firmaların listesini isteyebilirsin.</div>`
    : '<div class="sub">Bu ülkede Ticaret Bakanlığı\'nın müşavirliği ya da ataşeliği bulunmuyor.</div>';
  const upcoming = upcomingFairs(row);
  const fairs = upcoming.length
    ? `<ul class="fairs">${upcoming.map((fair) => `<li><b>${esc(fair.ad)}</b>
        <span>${esc(fair.sehir)}, ${esc(fairDates(fair))}</span><small>${esc(shorten(fair.konu.toLocaleLowerCase("tr-TR"), 70))}</small></li>`).join("")}</ul>`
    : '<div class="sub">Bakanlığın listesinde bu ülke ve ürünün için yaklaşan bir fuar yok. 2027 listesi yıl içinde genişliyor.</div>';
  const limits = row.restrictions.length ? `<div class="d-sec"><h3>Bildirilen ithalat kısıtlaması <span>DTÖ</span></h3>
      <ul class="reqs limits">${row.restrictions.map((item) => `<li><b>${esc(item.tur.map((kind) => RESTRICTION_KINDS[kind]).join(", "))}</b><p>${esc(item.metin_tr || shorten(item.metin, 260))}${item.genis ? " <em>Geniş bir ürün grubunu kapsıyor.</em>" : ""}</p>
        ${item.metin_tr ? `<small>Özgün ifade: ${esc(shorten(item.metin, 200))}</small>` : ""}
        ${item.belge ? `<a href="${esc(item.belge)}" target="_blank" rel="noopener">DTÖ bildirimi</a>` : ""}</li>`).join("")}</ul>
      </div>` : "";
  const duty = dutyInfo(row);
  const duties = duty
    ? `<ul class="contacts duty"><li><span>Türkiye menşeli ürüne</span><b>${esc(duty.applied)}</b></li><li><span>Genel oran</span><b>${esc(duty.general)}</b></li></ul>
       ${duty.basis || duty.note ? `<div class="sub">${esc([duty.basis && "Bu oran " + duty.basis + " uygulanır.", duty.note].filter(Boolean).join(" "))}</div>` : ""}`
    : '<div class="sub">Bu ülke için yüzde olarak belirlenmiş bir vergi oranı bulunamadı. Vergi kilo başına hesaplanıyor olabilir ya da ülke oranını bildirmemiş olabilir.</div>';
  return { limits, duty: `<div class="d-sec"><h3>Gümrük vergisi <span>${duty ? "DTÖ, " + duty.year : "DTÖ"}</span></h3>${duties}</div>`,
    entry: `<div class="d-sec"><h3>Ticaret Müşavirliği <span>T.C. Ticaret Bakanlığı</span></h3>${offices}</div>
    <div class="d-sec"><h3>Yaklaşan destekli fuarlar <span>T.C. Ticaret Bakanlığı</span></h3>${fairs}</div>
    <div class="d-sec"><h3>Olası şartlar <span>kontrol listesi</span></h3>
      ${row.requirements.length ? `<ul class="reqs">${row.requirements.map((item) => `<li><b>${esc(item.baslik)}</b><p>${esc(item.metin)}</p>
        <a href="${esc(item.url)}" target="_blank" rel="noopener">${esc(item.kurum)}</a></li>`).join("")}</ul>`
        : '<div class="sub">Bu ülke için hazır bir şart listemiz bulunmuyor. Şartları Ticaret Müşavirliği\'nden öğrenebilirsin.</div>'}
      ${link ? `<a class="ghost wide" href="${esc(link)}" target="_blank" rel="noopener">Bu ürünün resmi AB şartlarını gör</a>` : ""}
    </div>` };
}

// Ülke detayı üç sekmedir; seçili sekme başka ülkeye geçince de korunur.
const DETAIL_TABS = [["ozet", "Özet"], ["rakip", "Rakipler"], ["giris", "Pazara giriş"]];
let detailTab = "ozet";

function insightItems(row) {
  const lines = marketInsights(row);
  return lines.map((line) => `<li class="${lines.warnings.has(line) ? "warn" : ""}">${esc(line)}</li>`).join("");
}

function renderDetail() {
  const row = current.rows.find((item) => item.code === selected);
  const suppliers = suppliersOf(row);
  const factors = Object.keys(FACTORS).filter((key) => key in row.z)
    .map((key) => hbar(FACTORS[key], row.z[key], num(row.z[key] * 100, 0), "factor")).join("");
  const parts = entryParts(row);
  const priced = suppliers.filter((supplier) => supplier.unit_price);
  const prices = priced.length ? `<div class="d-sec"><h3>Birim fiyat <span>$/kg</span></h3>
      <ul class="contacts duty">${priced.map((supplier) => `<li><span${supplier.turkiye ? ' class="tr"' : ""}>${esc(supplier.name)}</span><b>${esc(num(supplier.unit_price, 2))}</b></li>`).join("")}
        ${row.unit_price ? `<li><span>Pazar ortalaması</span><b>${esc(num(row.unit_price, 2))}</b></li>` : ""}</ul></div>` : "";
  const panels = {
    ozet: `<div class="d-sec"><h3>Değerlendirme</h3><ul class="notes">${insightItems(row)}</ul></div>
      <div class="d-sec"><h3>İthalat, milyon $</h3>${trendChart(row)}</div>
      ${row.blocked ? "" : `<div class="d-sec"><h3>Neden bu sırada <span>0-100</span></h3>${factors}<div class="sub">Her ölçü, ülkeler birbiriyle karşılaştırılarak puanlanır. Bu ülkenin veri güveni ${confidenceLabel(row.kappa).toLowerCase()} düzeydedir.</div></div>`}`,
    rakip: `<div class="d-sec"><h3>Tedarikçi payları <span>${row.year}</span></h3>${suppliers.map((supplier) => hbar(supplier.name, supplier.share, pct(supplier.share), supplier.turkiye ? "tr" : "")).join("")}</div>
      ${prices}${parts.duty}`,
    giris: `${parts.limits}${parts.entry}
      <div class="d-sec d-foot">Vergi, kısıtlama ve şart bilgileri genel bilgilendirmedir. Sevkiyattan önce alıcı ülkenin gümrüğünden ve alıcından doğrula.</div>`,
  };
  const alert = row.restrictions.some((item) => !item.genis);
  $("detail").innerHTML = `
    <div class="d-head">
      <div class="name">${esc(nameOf(row))}<small>${row.rank}. sıra, ${esc(million(row.imports))} ithalat, ${growthCell(row.G_raw)}</small></div>
      <div class="big">${row.blocked ? "–" : num(row.score, 0)}<small>Skor</small></div>
    </div>
    <div class="d-tabs" role="tablist" aria-label="Ülke detayı">${DETAIL_TABS.map(([key, label]) =>
      `<button type="button" role="tab" data-tab="${key}" aria-selected="${key === detailTab}">${label}${key === "giris" && alert ? '<i title="Bildirilen kısıtlama var"></i>' : ""}</button>`).join("")}</div>
    <div role="tabpanel">${panels[detailTab]}</div>`;
}

const COLUMNS = [
  { key: "score", label: "Skor" },
  { key: "imports", label: "İthalat, mn $" },
  { key: "G_raw", label: "Yıllık büyüme" },
  { key: "tr_share", label: "Türkiye payı", cls: "col-share" },
];

const rowHtml = (row, step) => `
    <tr class="row${row.code === selected ? " selected" : ""}" data-code="${row.code}" tabindex="0" aria-selected="${row.code === selected}">
      <td>${row.rank}</td>
      <td>${isoTag(row.iso2)}${esc(nameOf(row))}${row.blocked ? '<span class="badge stop">Ticaret durdu</span>' : isNetExporter(row) ? '<span class="badge">Net ihracatçı</span>' : ""}</td>
      <td>${row.blocked ? '<span class="score">–</span>' : scoreCell(row.score, step.get(row.code))}</td><td>${esc(num(row.imports / 1e6))}</td><td>${growthCell(row.G_raw)}</td>
      <td class="col-share">${esc(pct(row.tr_share))}</td><td class="col-conf">${confidenceLabel(row.kappa)}</td></tr>`;

function renderTable() {
  const rows = [...current.rows].sort((a, b) => sort.dir * (a[sort.key] - b[sort.key]));
  const visible = showAll ? rows : rows.slice(0, VISIBLE_ROWS);
  const { step } = classify(current.rows, "score");
  const head = COLUMNS.map((column) => {
    const sorted = sort.key === column.key ? ` aria-sort="${sort.dir < 0 ? "descending" : "ascending"}"` : "";
    return `<th class="${column.cls || ""}"${sorted}><button type="button" data-sort="${column.key}">${column.label}</button></th>`;
  }).join("");
  $("markets").innerHTML = `<div class="scroll"><table class="grid">
      <thead><tr><th>#</th><th>Ülke</th>${head}<th class="col-conf">Veri güveni</th></tr></thead>
      <tbody>${visible.map((row) => rowHtml(row, step)).join("")}</tbody></table></div>
    ${rows.length > VISIBLE_ROWS ? `<button type="button" class="more" id="more">${showAll ? "İlk " + VISIBLE_ROWS + " ülkeyi göster" : "Tüm " + rows.length + " ülkeyi göster"}</button>` : ""}`;
}

function select(code, fromKeyboard = false) {
  selected = code;
  renderTable();
  renderDetail();
  markMap($("report-map"), current.rows.find((row) => row.code === code).iso2);
  document.querySelectorAll(".pick").forEach((pick) => pick.classList.toggle("selected", Number(pick.dataset.code) === code));
  if (fromKeyboard) {
    const row = document.querySelector(`tr.row[data-code="${code}"]`);
    if (row) row.focus({ preventScroll: true });
  }
  // Dar ekranda detay tablonun altındadır; seçim yapılınca oraya kaydırılır.
  if (window.matchMedia("(max-width: 1080px)").matches) $("detail").scrollIntoView({ behavior: "smooth", block: "start" });
}

function renderReport(report) {
  const rows = report.rows, path = report.product_path;
  rows.forEach((row, index) => { row.rank = index + 1; });
  current = report;
  sort = { key: "score", dir: -1 };
  showAll = false;
  const asked = rows.find((row) => row.iso2 && row.iso2 === wanted);
  wanted = "";
  selected = (asked || rows[0]).code;

  const labels = path ? productLabels(path) : { title: report.product || dotted(report.hs6), sub: "" };
  const count = rows.length;
  // Toplamlar yalnızca aday pazarları sayar: ticaretin durduğu ülkeler listede görünür ama toplama girmez.
  const tradable = rows.filter((row) => !row.blocked);
  const total = tradable.reduce((sum, row) => sum + row.imports, 0);
  const fromTurkiye = tradable.reduce((sum, row) => sum + row.imports * row.tr_share, 0);
  const candidates = tradable.length;
  const biggest = tradable.reduce((a, b) => (b.imports > a.imports ? b : a));
  const fastest = tradable.reduce((a, b) => (b.G > a.G ? b : a));
  const group = report.growth_basis ? report.growth_basis.slice(0, 2) + "." + report.growth_basis.slice(2) : "";
  const picks = rows.slice(0, 3).map((row, index) => `
    <button type="button" class="pick${row.code === selected ? " selected" : ""}" data-code="${row.code}">
      <span class="pick-top"><span class="order">${index + 1}</span><span class="country">${esc(nameOf(row))}</span><span class="big">${num(row.score, 0)}</span></span>
      <span class="why">${esc(whyText(row))}</span>
      <span class="facts">${esc(million(row.imports))} ithalat, Türkiye'nin payı ${esc(pct(row.tr_share))}</span></button>`).join("");

  const insightPanel = `<section class="insights">
      <h2>Öne çıkanlar</h2>
      <div class="insight-grid">${summaryInsights(report).map((item) => `<div><h3>${item.title}</h3><p>${esc(item.text)}</p></div>`).join("")}</div>
    </section>`;

  document.title = shorten(labels.title, 50) + " | İhraçbul";
  $("report").innerHTML = `
    <div class="rhead">
      <div>
        <h1>${esc(shorten(labels.title, 120))}</h1>
        ${labels.sub ? `<p class="path">${esc(labels.sub)}</p>` : ""}
        <p class="meta"><span>GTİP ${esc(dotted(report.hs6))}</span><span>Veri yılı ${report.t0}</span><span>${count} ülke</span></p>
      </div>
      <div class="actions">
        <button type="button" class="ghost" id="copy">Bağlantıyı kopyala</button>
        <button type="button" class="ghost" id="print">PDF indir</button>
      </div>
    </div>
    <div class="kpis">
      <div><span>Aday pazarların ithalatı</span><b>${esc(million(total))}</b><small>${candidates} aday pazarın toplamı</small></div>
      <div><span>Türkiye'nin payı</span><b>${esc(pct(total ? fromTurkiye / total : 0))}</b><small>${esc(million(fromTurkiye))} ihracat</small></div>
      <div><span>En büyük pazar</span><b>${esc(nameOf(biggest))}</b><small>${esc(million(biggest.imports))}</small></div>
      <div><span>En güçlü büyüme</span><b>${esc(nameOf(fastest))}</b><small>yılda ortalama ${esc(pct(fastest.G_raw))}</small></div>
    </div>
    <div class="overview">
      <div class="map" id="report-map"></div>
      <div class="picks"><h2>En uygun üç pazar</h2>${picks}</div>
    </div>
    <div class="board">
      <section class="panel">
        <div class="panel-head"><b>Tüm pazarlar</b><span class="count">Başlığa tıkladığında tablo ve harita o ölçüye göre değişir</span></div>
        <div id="markets"></div>
      </section>
      <aside class="panel" id="detail" aria-live="polite"></aside>
    </div>
    ${insightPanel}
    <section class="insights steps">
      <h2>Sonraki adımlar</h2>
      <div class="insight-grid">${nextSteps(report).map((item) => `<div><h3>${item.title}</h3><p>${esc(item.text)}</p></div>`).join("")}</div>
    </section>
    <div class="reading">
      <h2>Raporu okurken</h2>
      <ul>
        <li>Skor, bu ürün için ülkelerin birbirine göre sırasını gösterir. Farklı ürünlerin skorları birbiriyle karşılaştırılamaz.</li>
        <li>İthalatı ${esc(million(report.m_min))} değerinin altında kalan pazarlar listeye alınmadı.</li>
        <li>Küçük pazarlarda ve aktarma merkezlerinde büyüme oranı skoru daha az etkiler. Tabloda gördüğün oran ise düzeltilmemiş veridir.</li>
        <li>${report.tariffs ? "Gümrük vergisi oranları, ülkelerin Dünya Ticaret Örgütü'ne bildirdiği yüzde oranlarıdır. Kilo başına alınan vergileri, ek vergileri ve kotaları kapsamaz." : "Bu raporda gümrük vergisi verisi alınamadığı için skor beş ölçüyle hesaplandı."} Yakınlık, ülkenin Türkiye'ye kuş uçuşu uzaklığıyla ölçülür ve navlun fiyatını göstermez. Analiz, ürün kodunun ilk 6 hanesi üzerinden yapılır.</li>
        ${group ? `<li>Bu ürün kodu yakın zamanda tanımlandığı için eski yılların verisi bulunmuyor. Yıllık büyüme, kodun bağlı olduğu ürün grubunun (${esc(group)}) ithalatından hesaplandı.</li>` : ""}
        ${rows.some((row) => row.blocked) ? "<li>Türkiye'nin ticareti durdurduğu ülkeler puanlanmaz ve listenin sonunda \"Ticaret durdu\" etiketiyle gösterilir.</li>" : ""}
        <li>Ticaret verileri UN Comtrade'den alınmıştır. Talebin yüksek olması satışı garanti etmez. Sertifika, dağıtım ve alıcı koşullarını ayrıca araştırman gerekir.</li>
      </ul>
      <p class="report-flag">Bu raporda yanlış ya da eksik bir bilgi gördüysen <a href="mailto:ihracbul@gmail.com?subject=${encodeURIComponent("Rapor hatası: GTİP " + dotted(report.hs6))}&body=${encodeURIComponent("Rapor: " + location.href + "\n\nGördüğüm hata:\n")}">bize bildirebilirsin</a>.</p>
    </div>`;
  renderTable();
  renderDetail();
  drawReportMap();
  if (asked) $("detail").scrollIntoView({ block: "center" });
}

// Rapor haritası tablonun sıralandığı ölçüye göre boyanır.
async function drawReportMap() {
  const report = current;
  try { await loadWorld(); } catch (error) { return; }          // harita gelmezse tablo yeterlidir
  if (current !== report || !$("report-map")) return;
  paintMap($("report-map"), report.rows, sort.key);
  markMap($("report-map"), report.rows.find((row) => row.code === selected).iso2);
}

$("report").addEventListener("click", (event) => {
  const land = event.target.closest(".land.listed");
  if (land) return select(current.rows.find((row) => row.iso2 === land.dataset.iso).code);
  const sorter = event.target.closest("[data-sort]");
  if (sorter) {
    sort = { key: sorter.dataset.sort, dir: sort.key === sorter.dataset.sort ? -sort.dir : -1 };
    drawReportMap();
    return renderTable();
  }
  if (event.target.closest("#more")) { showAll = !showAll; return renderTable(); }
  const tab = event.target.closest("[data-tab]");
  if (tab) { detailTab = tab.dataset.tab; return renderDetail(); }
  if (event.target.closest("#print")) return printDocument();
  const copy = event.target.closest("#copy");
  if (copy) {
    navigator.clipboard.writeText(location.href).then(
      () => { copy.textContent = "Kopyalandı"; setTimeout(() => { copy.textContent = "Bağlantıyı kopyala"; }, 1800); },
      () => { copy.textContent = "Kopyalanamadı"; });
    return;
  }
  const target = event.target.closest("tr.row, .pick[data-code]");
  if (target) select(Number(target.dataset.code));
});
$("report").addEventListener("keydown", (event) => {
  const row = event.target.closest("tr.row");
  if (row && (event.key === "Enter" || event.key === " ")) { event.preventDefault(); select(Number(row.dataset.code), true); }
});

let loadId = 0;

function fail(message) {
  $("report").innerHTML = "";
  $("status").className = "error";
  $("status").textContent = message;
}

async function load(hs6) {
  const id = ++loadId, status = $("status");
  $("report").innerHTML = '<div class="skeleton" aria-hidden="true"><div></div><div></div><div></div><div></div></div>';
  status.className = "";
  status.textContent = "Veriler alınıyor. Bir ürün ilk kez arandığında bu işlem 20-30 saniye sürebilir.";
  $("go").disabled = true;
  document.body.classList.add("loading");
  try {
    const response = await fetch("/api/rapor?gtip=" + encodeURIComponent(hs6));
    const payload = await response.json();
    if (id !== loadId) return;
    if (!response.ok) throw new Error(payload.error || "Rapor alınamadı.");
    if (!payload.rows.length) throw new Error("Bu ürün için yeterince büyük bir pazar bulunamadı.");
    status.textContent = "";
    renderReport(payload);
  } catch (error) {
    if (id !== loadId) return;
    fail(error instanceof TypeError || error instanceof SyntaxError
      ? "Sunucuya ulaşılamadı. Sayfayı yenileyip tekrar dene." : error.message);
  } finally {
    if (id === loadId) {
      $("go").disabled = false;
      document.body.classList.remove("loading");
    }
  }
}

/* ---------- Giriş ve hesap ---------- */

const login = $("login");

function signOut() {
  adopt(SIGNED_OUT);
  saveAccess();
}

function showLogin(pane) {
  ["lg-form", "lg-sent", "lg-account"].forEach((id) => { $(id).hidden = id !== pane; });
  if (!login.open) login.showModal();
}

$("account").addEventListener("click", () => {
  if (!access.email) return go("/giris");
  $("ac-name").value = access.ad;
  $("ac-company").value = access.firma;
  // Şifresi olmayan (yalnızca e-posta bağlantısıyla girmiş) üye mevcut şifre sorulmadan şifre belirler.
  $("ac-pass-title").textContent = access.sifre_var ? "Şifreyi değiştir" : "Şifre belirle";
  $("ac-old-wrap").hidden = !access.sifre_var;
  $("ac-setpass").open = !access.sifre_var;
  $("ac-error").hidden = $("ac-saved").hidden = true;
  $("ac-pass").value = $("ac-old").value = "";
  $("ac-email").textContent = access.email;
  showLogin("lg-account");
});

$("lg-send").addEventListener("click", async () => {
  const field = $("lg-email"), problem = $("lg-error");
  const fail = (message) => { problem.textContent = message; problem.hidden = false; $("lg-send").disabled = false; };
  problem.hidden = true;
  if (!field.checkValidity()) return fail("Geçerli bir e-posta adresi yaz.");
  $("lg-send").disabled = true;
  try {
    const response = await postJson("/api/giris", { eposta: field.value });
    const payload = await response.json();
    if (!response.ok) return fail(payload.error || "Giriş bağlantısı gönderilemedi.");
    $("lg-sent-text").textContent = payload.gonderildi
      ? `${field.value} adresine bir giriş bağlantısı gönderdik. Bağlantı 20 dakika boyunca geçerlidir.`
      : "Deneme sürümünde e-posta gönderilmiyor. Giriş bağlantını aşağıda bulabilirsin.";
    $("lg-demo").hidden = !payload.demo_baglanti;
    if (payload.demo_baglanti) $("lg-demo").href = payload.demo_baglanti;
    else $("lg-demo").removeAttribute("href");
    $("lg-send").disabled = false;
    showLogin("lg-sent");
  } catch (error) {
    fail("Sunucuya ulaşılamadı. Tekrar dene.");
  }
});
$("lg-email").addEventListener("keydown", (event) => { if (event.key === "Enter") $("lg-send").click(); });
$("ac-logout").addEventListener("click", () => { login.close(); signOut(); });
login.addEventListener("click", (event) => { if (event.target === login || event.target.closest("[data-close]")) login.close(); });

/* ---------- Giriş ve kayıt sayfası ---------- */

// Üyelik isteyen bir işlemden gelindiyse kayıt ya da girişten sonra o sayfaya dönülür.
function askToJoin(message = "PDF indirmek için ücretsiz bir hesap açman yeterli. Hesabın varsa giriş yapabilirsin.") {
  try { sessionStorage.setItem("fr-donus", location.pathname); } catch (error) { /* dönüş adresi tutulamazsa ana sayfaya gidilir */ }
  go("/kayit");
  $("au-signup-note").textContent = message;
  $("au-signup-note").hidden = false;
}

function returnPath() {
  let path = "/";
  try { path = sessionStorage.getItem("fr-donus") || "/"; sessionStorage.removeItem("fr-donus"); } catch (error) { /* ana sayfa */ }
  return /^\/rapor\/\d{6}$/.test(path) ? path : "/";
}

function showAuth(signup) {
  if (access.email) return go("/");                 // giriş yapılmışsa bu sayfanın işi yok
  $("au-login").hidden = signup;
  $("au-signup").hidden = !signup;
  $("tab-giris").setAttribute("aria-selected", String(!signup));
  $("tab-kayit").setAttribute("aria-selected", String(signup));
  $("au-login-error").hidden = $("au-signup-error").hidden = $("au-signup-note").hidden = true;
}

// Form gönderilir, yanıt oturum olarak kaydedilir ve ana sayfaya dönülür.
async function submitAuth(url, body, button, problem) {
  const label = button.textContent;
  const fail = (message) => { problem.textContent = message; problem.hidden = false; button.disabled = false; button.textContent = label; };
  problem.hidden = true;
  button.disabled = true;
  button.textContent = "Bekle…";
  try {
    const response = await postJson(url, body);
    const payload = await response.json();
    if (!response.ok) return fail(payload.error || "İşlem tamamlanamadı. Tekrar dene.");
    adopt(payload);
    saveAccess();
    button.disabled = false;
    button.textContent = label;
    go(returnPath());
  } catch (error) {
    fail("Sunucuya ulaşılamadı. Tekrar dene.");
  }
}

$("au-login").addEventListener("submit", (event) => {
  event.preventDefault();
  const problem = $("au-login-error");
  if (!$("au-email").checkValidity() || !$("au-pass").value) { problem.textContent = "E-posta adresini ve şifreni yaz."; problem.hidden = false; return; }
  submitAuth("/api/giris-sifre", { eposta: $("au-email").value, sifre: $("au-pass").value }, $("au-login-go"), problem);
});

$("au-signup").addEventListener("submit", (event) => {
  event.preventDefault();
  const problem = $("au-signup-error");
  const stop = (message) => { problem.textContent = message; problem.hidden = false; };
  if (!$("su-name").value.trim()) return stop("Adını ve soyadını yaz.");
  if (!$("su-email").checkValidity()) return stop("Geçerli bir e-posta adresi yaz.");
  if ($("su-pass").value.length < 8) return stop("Şifren en az 8 karakter olmalı.");
  if (!$("su-consent").checked) return stop("Devam etmek için kullanım koşullarını ve gizlilik metnini onayla.");
  submitAuth("/api/kayit", { ad: $("su-name").value, firma: $("su-company").value, eposta: $("su-email").value, sifre: $("su-pass").value }, $("au-signup-go"), problem);
});

$("au-forgot").addEventListener("click", () => {
  $("lg-email").value = $("au-email").value;
  $("lg-error").hidden = true;
  showLogin("lg-form");
});

$("ac-save").addEventListener("click", async () => {
  const problem = $("ac-error"), password = $("ac-pass").value;
  const stop = (message) => { problem.textContent = message; problem.hidden = false; };
  problem.hidden = $("ac-saved").hidden = true;
  if (!$("ac-name").value.trim()) return stop("Adını ve soyadını yaz.");
  if (password && password.length < 8) return stop("Şifren en az 8 karakter olmalı.");
  if (password && access.sifre_var && !$("ac-old").value) return stop("Şifreni değiştirmek için mevcut şifreni de yaz.");
  try {
    const response = await postJson("/api/profil", { t: access.token, ad: $("ac-name").value, firma: $("ac-company").value,
      ...(password ? { sifre: password, eski: $("ac-old").value } : {}) });
    const payload = await response.json();
    if (!response.ok) return stop(payload.error || "Bilgilerin kaydedilemedi.");
    adopt(payload);
    saveAccess();
    $("ac-pass").value = $("ac-old").value = "";
    $("ac-pass-title").textContent = "Şifreyi değiştir";
    $("ac-old-wrap").hidden = false;
    $("ac-setpass").open = false;
    $("ac-saved").hidden = false;
  } catch (error) { stop("Sunucuya ulaşılamadı. Tekrar dene."); }
});

// E-postadaki bağlantıyla gelindi: kod sunucuda onaylanır, oturum açılır ve adres çubuğundaki kod silinir.
async function finishLogin() {
  const code = new URLSearchParams(location.search).get("k") || "";
  history.replaceState({}, "", "/");
  try {
    const response = await postJson("/api/giris-onay", { k: code });
    const payload = await response.json();
    if (response.ok) {
      adopt(payload);
      saveAccess();
    } else {
      route();
      $("lg-error").textContent = payload.error;
      $("lg-error").hidden = false;
      return showLogin("lg-form");
    }
  } catch (error) { /* bağlantı yoksa ana sayfa açılır */ }
  route();
  if (access.email) $("account").click();
}

// Oturum her açılışta tazelenir: başka cihazda değişen hesap bilgileri buraya da yansır.
async function refreshSession() {
  if (!access.token) return;
  try {
    const response = await fetch("/api/hesap?t=" + encodeURIComponent(access.token));
    if (!response.ok) return;
    adopt(await response.json());
    saveAccess();
  } catch (error) { /* çevrimdışı: eldeki oturumla devam */ }
}

/* ---------- Sayfa yönlendirme: "/" ana sayfa, "/rapor/<kod>" rapor ---------- */

const LEGAL_PAGES = {
  "/ekip": { id: "ekip-sayfa", title: "Ekip" },
  "/giris": { id: "giris-sayfa", title: "Giriş yap" },
  "/kayit": { id: "giris-sayfa", title: "Kayıt ol" },
  "/gizlilik": { id: "gizlilik-sayfa", title: "Gizlilik ve kişisel veriler" },
  "/kosullar": { id: "kosullar-sayfa", title: "Kullanım koşulları" },
};

function route() {
  const match = location.pathname.match(/^\/rapor\/(\d{6})\/?$/);
  const legal = LEGAL_PAGES[location.pathname];
  if (location.pathname === "/giris" && new URLSearchParams(location.search).has("k")) return finishLogin();
  if (legal && legal.id === "giris-sayfa") showAuth(location.pathname === "/kayit");
  const known = match || legal || location.pathname === "/";
  // Bilinmeyen adres rapor görünümünde bir hata iletisiyle karşılanır; arama kutusu üst şeritte kalır.
  const view = match || !known ? "report" : legal ? "legal" : "home";
  document.querySelectorAll(".legal").forEach((page) => { page.hidden = !legal || (page.id || page.dataset.with) !== legal.id; });
  ["home", "report", "legal"].forEach((name) => document.body.classList.toggle("view-" + name, name === view));
  // Arama formu tek bir öğedir; ana sayfada giriş bölümünde, diğer görünümlerde üst şeritte durur.
  $(view === "home" ? "hero-search" : "head-search").appendChild($("form"));
  closeSuggestions();
  if (match) return load(match[1]);
  loadId++;
  current = null;
  document.title = legal ? legal.title + " | İhraçbul" : TITLE;
  document.body.classList.remove("loading");
  $("go").disabled = false;
  $("status").textContent = "";
  $("report").innerHTML = "";
  if (view === "home") loadPreview();
  if (!known) {
    document.title = "Sayfa bulunamadı · İhraçbul";
    fail("Bu adreste bir sayfa yok. Üstteki kutudan ürün arayabilir ya da ana sayfaya dönebilirsin.");
  }
}

function go(path) {
  if (path !== location.pathname) history.pushState({}, "", path);
  route();
  window.scrollTo(0, 0);
}

window.addEventListener("popstate", route);
document.addEventListener("click", (event) => {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.button) return;
  const link = event.target.closest("a[data-hs6], a[data-home], a[data-route]");
  if (!link) return;
  event.preventDefault();
  input.value = "";
  go(link.getAttribute("href"));
});

const postJson = (path, body) => fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

/* ---------- Arama ---------- */

const input = $("gtip"), suggest = $("suggest");
let suggestions = [], active = -1, searchId = 0;
// Kutu darsa kısa ipucu yazılır, yazı kırpılmasın.
new ResizeObserver(() => { input.placeholder = input.clientWidth >= 290 ? "Ürün adı ya da GTİP kodu" : "Ürün ya da GTİP"; }).observe(input);

// Sunucuya ulaşılamazsa null döner (boş liste "eşleşme yok" demektir).
async function fetchSuggestions(query) {
  try {
    const response = await fetch("/api/ara?q=" + encodeURIComponent(query));
    return response.ok ? await response.json() : null;
  } catch (error) {
    return null;
  }
}

function showSuggestions(emptyNote = "") {
  suggest.hidden = !suggestions.length && !emptyNote;
  input.setAttribute("aria-expanded", String(!suggest.hidden));
  if (!suggestions.length) { suggest.innerHTML = emptyNote ? `<li class="empty">${esc(emptyNote)}</li>` : ""; return; }
  suggest.innerHTML = suggestions.map((item, index) => {
    const labels = productLabels(item.path);
    return `<li role="option" data-index="${index}" aria-selected="${index === active}" class="${index === active ? "active" : ""}">
      <span class="hs">${esc(dotted(item.hs6))}</span>
      <span><div class="name">${esc(shorten(labels.title, 110))}</div>
        ${labels.sub ? `<div class="context">${esc(labels.sub)}</div>` : ""}</span></li>`;
  }).join("");
}

function closeSuggestions() {
  searchId++;
  suggestions = [];
  active = -1;
  showSuggestions();
}

function choose(item) {
  input.value = shorten(productLabels(item.path).title, 70);
  go("/rapor/" + item.hs6);
}

input.addEventListener("input", async () => {
  const id = ++searchId, query = input.value.trim();
  const found = query.length >= 2 ? await fetchSuggestions(query) : [];
  if (id !== searchId) return;
  suggestions = found || [];
  active = -1;
  showSuggestions(found && !found.length && query.length >= 2 ? "Bu kelimeyle eşleşen bir ürün bulunamadı. Başka bir kelime deneyebilirsin." : "");
});
input.addEventListener("keydown", (event) => {
  if (!suggestions.length || !["ArrowDown", "ArrowUp", "Escape"].includes(event.key)) return;
  event.preventDefault();
  if (event.key === "Escape") return closeSuggestions();
  active = (active + (event.key === "ArrowDown" ? 1 : -1) + suggestions.length) % suggestions.length;
  showSuggestions();
  const item = suggest.querySelector(".active");
  if (item) item.scrollIntoView({ block: "nearest" });
});
suggest.addEventListener("mousedown", (event) => {
  const item = event.target.closest("li[data-index]");
  if (item) { event.preventDefault(); choose(suggestions[item.dataset.index]); }
});
document.addEventListener("click", (event) => {
  if (!event.target.closest(".search")) closeSuggestions();
});

// Kod yazıldıysa doğrudan rapor. Ad yazıldıysa: tek eşleşme varsa o, birden fazlaysa kullanıcı listeden seçer.
async function submit(query) {
  if (!query) return;
  const digits = query.replace(/\D/g, "");
  if (/^[\d.\s]+$/.test(query) && digits.length >= 6) return go("/rapor/" + digits.slice(0, 6));
  if (active >= 0 && suggestions[active]) return choose(suggestions[active]);
  const id = ++searchId, found = await fetchSuggestions(query);
  if (id !== searchId) return;
  suggestions = found || [];
  active = -1;
  if (found && found.length === 1) return choose(found[0]);
  showSuggestions(found === null ? "Sunucuya ulaşılamadı. Sayfayı yenileyip tekrar dene."
    : found.length ? "" : "Bu adla bir ürün bulunamadı. Daha genel bir kelime yazabilir ya da GTİP kodunu deneyebilirsin.");
  input.focus();
}

$("form").addEventListener("submit", (event) => {
  event.preventDefault();
  submit(input.value.trim());
});

/* ---------- Ana sayfa: örnek ürünlerin haritası, tablosu ve rapor kesiti ---------- */

const SAMPLES = [
  { hs6: "080222", name: "İç fındık", kesit: true },     // rapor kesitinin ve skor hesabının ürünü (server.py SHEET_SAMPLE)
  { hs6: "570242", name: "Makine halısı" },
  { hs6: "150920", name: "Sızma zeytinyağı" },
  { hs6: "251512", name: "Blok mermer" },
];
const SAMPLE_INTERVAL = 9000;             // ms; ziyaretçi masaya dokunana kadar örnekler kendiliğinden değişir
const SAMPLE_ROWS = 10;
const CALM = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
let previewLoaded = false, sampleIndex = -1, sampleTimer = null;

function renderTabs() {
  $("sample-tabs").innerHTML = SAMPLES.map((sample, index) =>
    `<button type="button" data-sample="${index}" aria-pressed="${index === sampleIndex}"${sample.rows ? "" : " disabled"}>${esc(sample.name)}</button>`).join("");
}

function showSample(index) {
  const sample = SAMPLES[index];
  if (!sample.rows) return;
  sampleIndex = index;
  renderTabs();
  $("sample-link").href = "/rapor/" + sample.hs6;
  $("sample-link").textContent = `${sample.rows.length} ülkelik raporun tamamını aç`;
  const { step } = classify(sample.rows, "score"), body = $("preview-list");
  // Satırlar yerinde durur, yalnızca içleri değişir; böylece skor çubukları eski uzunluğundan yenisine kayar.
  while (body.rows.length < SAMPLE_ROWS) {
    body.insertRow().innerHTML = '<td></td><td></td><td><span class="score"><span></span><i><b style="width:0"></b></i></span></td><td></td><td></td>';
  }
  void body.offsetWidth;
  [...body.rows].forEach((line, position) => {
    const row = sample.rows[position];
    line.hidden = !row || row.blocked;
    if (line.hidden) return;
    line.className = "row";
    line.dataset.iso = row.iso2 || "";
    const [rank, country, score, imports, growth] = line.cells, bar = score.querySelector("b");
    rank.textContent = position + 1;
    country.textContent = nameOf(row);
    score.querySelector("span span").textContent = num(row.score, 0);
    bar.className = "k" + step.get(row.code);
    bar.style.width = row.score + "%";
    imports.textContent = num(row.imports / 1e6);
    growth.innerHTML = growthCell(row.G_raw);
  });
  $("sample-source").textContent = `GTİP ${dotted(sample.hs6)}, ${sample.t0} yılı ithalat verisi. Kaynak UN Comtrade ve Dünya Ticaret Örgütü. Ayrıntısını görmek istediğin ülkeye tıkla.`;
  paintMap($("worldmap"), sample.rows, "score");
}

// Üstteki kur satırı. Kurlar iki dakikada bir yenilenir.
async function loadRates() {
  try {
    const response = await fetch("/api/doviz");
    if (!response.ok) throw new Error("kur");
    const data = await response.json();
    // Kur değişimi küçük olduğu için iki ondalıkla gösterilir.
    const change = (rate) => ` <span class="${rate >= 0 ? "up" : "down"}">${rate >= 0 ? "+" : "-"}%${num(Math.abs(rate) * 100, 2)}</span>`;
    $("ticker-track").innerHTML = data.kurlar.map((rate) =>
      `<span><b>${esc(rate.kod)}</b> ${num(rate.alis, 4)}${rate.degisim === null ? "" : change(rate.degisim)}</span>`).join("");
    const day = new Date(data.tarih).toLocaleDateString("tr-TR", { day: "numeric", month: "long" });
    $("ticker-label").textContent = data.kaynak === "piyasa" ? `Döviz kuru, saat ${data.saat}` : `TCMB kuru, ${day}`;
    $("ticker").hidden = false;
  } catch (error) { $("ticker").hidden = !$("ticker-track").textContent; }     // yeri baştan ayrılır; kur gelmezse satır kaldırılır
}
setInterval(() => { if (document.body.classList.contains("view-home") && !document.hidden) loadRates(); }, 120000);

// Rapor kesiti: örnek raporun birinci pazarından gerçek bilgiler.
function fillExtract(row, t0) {
  const duty = dutyInfo(row), office = row.offices[0], fairs = upcomingFairs(row).slice(0, 2);
  $("extract").innerHTML = `
    <div class="extract-head"><b>${esc(nameOf(row))}</b><span>Skor ${num(row.score, 0)}</span><span>${esc(million(row.imports))} ithalat</span><span>Yıllık büyüme ${growthCell(row.G_raw)}</span></div>
    <section><h3>Talep</h3><p>Yıllara göre ithalat, milyon $</p>${trendChart(row)}</section>
    <section><h3>Rakipler ve fiyat</h3><p>${t0} yılındaki paylar ve kilo fiyatı</p>
      <table class="mini"><thead><tr><th>Ülke</th><th>Pay</th><th>$/kg</th></tr></thead><tbody>${suppliersOf(row).slice(0, 5).map((supplier) =>
        `<tr${supplier.turkiye ? ' class="tr"' : ""}><td>${esc(supplier.name)}</td><td>${esc(pct(supplier.share))}</td><td>${supplier.unit_price ? esc(num(supplier.unit_price, 2)) : ""}</td></tr>`).join("")}</tbody></table></section>
    <section><h3>Gümrük ve pazara giriş</h3><p>Vergi oranı, müşavirlik ve fuarlar</p>
      <dl class="mini-list">
        ${duty ? `<div><dt>Türkiye menşeli ürüne vergi</dt><dd>${esc(duty.applied)}</dd></div><div><dt>Genel vergi oranı</dt><dd>${esc(duty.general)}</dd></div>` : ""}
        ${office ? `<div><dt>${esc(office.sehir)} Ticaret Müşavirliği</dt><dd><a href="mailto:${esc(office.eposta)}">${esc(office.eposta)}</a></dd></div>` : ""}
        ${fairs.map((fair) => `<div><dt>${esc(fair.ad)}</dt><dd>${esc(fair.sehir)}, ${esc(fairDates(fair))}</dd></div>`).join("")}
      </dl></section>`;
  $("extract").hidden = false;
}

// Yöntem tablosu: aynı ülkenin ölçü puanları ve skora katkısı.
function fillMethod(row, weights) {
  $("m-country").textContent = `Örnek puan (${nameOf(row)})`;
  document.querySelectorAll(".method [data-factor]").forEach((line) => {
    const key = line.dataset.factor;
    line.querySelector(".m-point").textContent = num(row.z[key] * 100, 0);
    line.querySelector(".m-add").textContent = num(row.z[key] * weights[key] * 100);
  });
  $("m-total").textContent = num(row.score);
}

function stopRotation() {
  clearInterval(sampleTimer);
  sampleTimer = null;
}

function startRotation() {
  if (CALM) return;
  sampleTimer = setInterval(() => {
    if (!document.body.classList.contains("view-home") || document.hidden || $("masa").matches(":hover")) return;
    let next = (sampleIndex + 1) % SAMPLES.length;
    while (!SAMPLES[next].rows) next = (next + 1) % SAMPLES.length;
    showSample(next);
  }, SAMPLE_INTERVAL);
}

async function loadPreview() {
  if (previewLoaded) return;
  previewLoaded = true;
  renderTabs();
  loadRates();
  const map = loadWorld().catch(() => null);          // harita çizilemezse tablo yine gösterilir
  await Promise.all(SAMPLES.map(async (sample, index) => {
    try {
      const response = await fetch("/api/ornek?gtip=" + sample.hs6);
      if (!response.ok) return;
      const payload = await response.json();
      if (!payload.rows.length) return;
      await map;
      sample.rows = payload.rows;
      sample.t0 = payload.t0;
      if (payload.kesit) {
        fillExtract(payload.kesit.satir, payload.t0);
        fillMethod(payload.kesit.satir, payload.kesit.agirlik);
      }
      if (index === 0) showSample(0);
      else renderTabs();
    } catch (error) { /* bu örnek atlanır */ }
  }));
  const first = SAMPLES.findIndex((sample) => sample.rows);
  $("masa").hidden = first < 0;
  if (first < 0) return;
  if (sampleIndex < 0) showSample(first);
  startRotation();
}

$("masa").addEventListener("click", (event) => {
  const tab = event.target.closest("[data-sample]");
  if (tab) { stopRotation(); return showSample(Number(tab.dataset.sample)); }
  const place = event.target.closest(".land.listed, tr.row");
  if (!place) return;
  stopRotation();
  wanted = place.dataset.iso;
  go("/rapor/" + SAMPLES[sampleIndex].hs6);
});
// Tablodaki satırın üzerine gelince ülke haritada işaretlenir.
$("preview-list").addEventListener("mouseover", (event) => {
  const line = event.target.closest("tr.row");
  if (line) markMap($("worldmap"), line.dataset.iso);
});
$("preview-list").addEventListener("mouseleave", () => markMap($("worldmap"), ""));

/* ---------- İpucu balonu ---------- */

const tip = $("tip");
document.addEventListener("mousemove", (event) => {
  const target = event.target.closest("[data-tip]");
  if (!target) { tip.style.display = "none"; return; }
  tip.textContent = target.dataset.tip;
  tip.style.display = "block";
  tip.style.left = Math.min(event.clientX + 12, window.innerWidth - tip.offsetWidth - 8) + "px";
  tip.style.top = event.clientY + 14 + "px";
});

renderAccount();
route();
refreshSession();

/* ---------- Görünüm: aydınlık ya da karanlık ---------- */

$("theme").addEventListener("click", () => {
  const next = document.documentElement.dataset.theme === "light" ? "dark" : "light";
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem("fr-tema", next); } catch (error) { /* depolama kapalıysa seçim yalnızca bu sayfada geçerli */ }
});
