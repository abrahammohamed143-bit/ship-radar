'use strict';
/* رادار السفن — بحث عن مركب بالاسم، موقعه الحقيقي على الخريطة، تقدير وصوله لمينا،
   والمراكب اللي في المينا أو المتوقع دخولها.

   كل الأرقام جاية من بيانات AIS حقيقية من Open Waters AIS (شبكة مفتوحة بتجمع
   AISHub وغيرها). مفيش أي رقم متخيل: لو المصدر مش سامع المركب، الشاشة بتقول
   كده بدل ما تخمن. تقدير الوصول بيتحسب من موقع المركب وسرعته الحالية، ومكتوب
   جنبه إنه تقدير مننا مش إعلان من المركب. */

const APP_VERSION = 1;
const API = 'https://ais.openwaters.io';
const APK_URL = 'https://github.com/abrahammohamed143-bit/ship-radar/releases/latest/download/ship-radar.apk';
const VERSION_URL = 'https://github.com/abrahammohamed143-bit/ship-radar/releases/latest';
const NM_PER_KM = 0.539957;

/* أي خطأ في الواجهة بيتسجل هنا — بيساعدنا نعرف العيب من المتصفح بدل التخمين */
window.__errs = [];
window.addEventListener('error', (e) => { try { window.__errs.push(String(e.message)); } catch (x) {} });

const S = {
  ports: null, regions: null, official: null,
  stack: [], view: 'home',
  cache: new Map(),
  map: null, mapTimer: null,
  portState: null,
  lastQuery: '',
};

/* ============================ أدوات صغيرة ============================ */
const $ = (s) => document.querySelector(s);
function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function toast(msg, ms = 2600) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.add('hidden'), ms);
}
function fmt1(n) { return (Math.round(n * 10) / 10).toString(); }
function fmt0(n) { return Math.round(n).toString(); }

const AR_DAYS = ['الأحد', 'الاتنين', 'التلات', 'الأربع', 'الخميس', 'الجمعة', 'السبت'];
const AR_MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];

function relTime(iso) {
  if (!iso) return 'مش معروف';
  const t = Date.parse(iso);
  if (isNaN(t)) return 'مش معروف';
  const sec = Math.max(0, (Date.now() - t) / 1000);
  if (sec < 90) return 'قبل لحظات';
  const min = sec / 60;
  if (min < 60) return `قبل ${fmt0(min)} دقيقة`;
  const hr = min / 60;
  if (hr < 24) return `قبل ${fmt0(hr)} ساعة`;
  const d = hr / 24;
  if (d < 30) return `قبل ${fmt0(d)} يوم`;
  return `قبل ${fmt0(d / 30)} شهر`;
}
function clockLocal(iso) {
  const t = Date.parse(iso);
  if (isNaN(t)) return '—';
  const d = new Date(t);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}`;
}
function dateLocal(iso) {
  const t = Date.parse(iso);
  if (isNaN(t)) return '—';
  const d = new Date(t);
  return `${d.getDate()} ${AR_MONTHS[d.getMonth()]}`;
}
function durText(hours) {
  if (!isFinite(hours) || hours < 0) return '—';
  if (hours < 1) return `${fmt0(hours * 60)} دقيقة`;
  if (hours < 24) {
    const h = Math.floor(hours), m = Math.round((hours - h) * 60);
    return m ? `${h} س ${m} د` : `${h} ساعة`;
  }
  const d = Math.floor(hours / 24), h = Math.round(hours - d * 24);
  return h ? `${d} يوم و${h} س` : `${d} يوم`;
}
function haversineNm(lat1, lon1, lat2, lon2) {
  const R = 6371.0088; // km
  const p = Math.PI / 180;
  const dLat = (lat2 - lat1) * p, dLon = (lon2 - lon1) * p;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * p) * Math.cos(lat2 * p) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a))) * NM_PER_KM;
}
function coordText(lat, lon) {
  if (lat == null || lon == null) return '—';
  const ns = lat >= 0 ? 'N' : 'S', ew = lon >= 0 ? 'E' : 'W';
  return `${Math.abs(lat).toFixed(4)}°${ns} ${Math.abs(lon).toFixed(4)}°${ew}`;
}

/* أنواع المراكب حسب كود AIS */
function shipTypeAr(code) {
  const c = Number(code);
  if (!c) return 'مركب';
  if (c >= 70 && c <= 79) return 'مركب شحن';
  if (c >= 80 && c <= 89) return 'ناقلة';
  if (c >= 60 && c <= 69) return 'مركب ركاب';
  if (c === 30) return 'مركب صيد';
  if (c === 31 || c === 32) return 'مركب قطر';
  if (c === 35) return 'مركب عسكري';
  if (c === 36) return 'مركب شراعي';
  if (c === 37) return 'مركب ترفيهي';
  if (c === 50) return 'مرشد';
  if (c === 51) return 'إنقاذ';
  if (c === 52) return 'قطر';
  if (c === 53) return 'خدمة المينا';
  if (c === 55) return 'حرس سواحل';
  if (c >= 40 && c <= 49) return 'مركب عالي السرعة';
  if (c >= 90 && c <= 99) return 'أخرى';
  return 'مركب';
}
const NAV_AR = {
  0: 'سايرة بالموتور', 1: 'واقفة على المرسى', 2: 'مش تحت السيطرة', 3: 'حركتها محدودة',
  4: 'مقيدة بالغاطس', 5: 'رابطة على الرصيف', 6: 'جالسة على الأرض', 7: 'بتصطاد',
  8: 'شراعية', 9: 'محجوزة', 10: 'محجوزة', 11: 'محجوزة', 12: 'محجوزة', 13: 'محجوزة',
  14: 'في خطر', 15: 'مش معلنة',
};
const FLAGS = {
  EG: 'مصر', PA: 'باناما', LR: 'ليبيريا', MH: 'جزر مارشال', MT: 'مالطا', SG: 'سنغافورة',
  HK: 'هونج كونج', CY: 'قبرص', GR: 'اليونان', TR: 'تركيا', SA: 'السعودية', AE: 'الإمارات',
  DJ: 'جيبوتي', SD: 'السودان', JO: 'الأردن', OM: 'عمان', QA: 'قطر', KW: 'الكويت', BH: 'البحرين',
  YE: 'اليمن', LY: 'ليبيا', TN: 'تونس', DZ: 'الجزائر', MA: 'المغرب', LB: 'لبنان', SY: 'سوريا',
  IL: 'إسرائيل', IQ: 'العراق', IR: 'إيران', PK: 'باكستان', IN: 'الهند', LK: 'سريلانكا',
  BD: 'بنغلاديش', CN: 'الصين', TW: 'تايوان', KR: 'كوريا الجنوبية', JP: 'اليابان',
  PH: 'الفلبين', ID: 'إندونيسيا', MY: 'ماليزيا', TH: 'تايلاند', VN: 'فيتنام', MM: 'ميانمار',
  US: 'أمريكا', CA: 'كندا', MX: 'المكسيك', BR: 'البرازيل', AR: 'الأرجنتين', CL: 'تشيلي',
  PE: 'بيرو', CO: 'كولومبيا', VE: 'فنزويلا', GB: 'بريطانيا', DE: 'ألمانيا', FR: 'فرنسا',
  IT: 'إيطاليا', ES: 'إسبانيا', PT: 'البرتغال', NL: 'هولندا', BE: 'بلجيكا', DK: 'الدنمارك',
  NO: 'النرويج', SE: 'السويد', FI: 'فنلندا', PL: 'بولندا', RU: 'روسيا', UA: 'أوكرانيا',
  RO: 'رومانيا', BG: 'بلغاريا', HR: 'كرواتيا', SI: 'سلوفينيا', EE: 'إستونيا', LV: 'لاتفيا',
  LT: 'ليتوانيا', IE: 'أيرلندا', IS: 'أيسلندا', NG: 'نيجيريا', GH: 'غانا', KE: 'كينيا',
  TZ: 'تنزانيا', ZA: 'جنوب أفريقيا', ET: 'إثيوبيا', ER: 'إريتريا', SN: 'السنغال',
  CI: 'كوت ديفوار', CM: 'الكاميرون', AO: 'أنغولا', MZ: 'موزمبيق', MU: 'موريشيوس',
  SC: 'سيشل', MG: 'مدغشقر', AU: 'أستراليا', NZ: 'نيوزيلندا', VU: 'فانواتو', BZ: 'بليز',
  CW: 'كوراساو', BS: 'الباهاما', BM: 'برمودا', GI: 'جبل طارق', IM: 'جزيرة مان',
  AG: 'أنتيجوا', BB: 'باربادوس', HN: 'هندوراس', GT: 'جواتيمالا', EC: 'الإكوادور',
};
function flagAr(code) { return code ? (FLAGS[String(code).toUpperCase()] || String(code).toUpperCase()) : '—'; }

/* ============================ طبقة البيانات ============================ */
function apiUrl(path, params) {
  const u = new URL(API + path);
  if (params) for (const k in params) if (params[k] != null && params[k] !== '') u.searchParams.set(k, params[k]);
  return u.toString();
}
async function api(path, params, ttl) {
  const url = apiUrl(path, params);
  const hit = S.cache.get(url);
  if (hit && Date.now() - hit.t < (ttl || 60000)) return hit.v;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 22000);
  let res;
  try {
    res = await fetch(url, { signal: ctrl.signal, cache: 'no-store' });
  } catch (e) {
    clearTimeout(timer);
    throw new Error('الشبكة مش راضية توصل للمصدر — اتأكد من النت وجرب تاني');
  }
  clearTimeout(timer);
  if (res.status === 429) throw new Error('المصدر رفض الطلب (طلبات كتير) — استنى دقيقة وجرب');
  if (res.status === 404) return null;
  if (!res.ok) throw new Error('المصدر رد بخطأ ' + res.status);
  const j = await res.json();
  S.cache.set(url, { t: Date.now(), v: j });
  return j;
}
function norm(f) {
  const p = (f && f.properties) || {};
  const c = f && f.geometry && f.geometry.coordinates;
  return {
    mmsi: p.mmsi, name: p.name || '', lat: c ? c[1] : null, lon: c ? c[0] : null,
    sog: typeof p.sog === 'number' ? p.sog : null,
    cog: typeof p.cog === 'number' ? p.cog : null,
    heading: typeof p.heading === 'number' ? p.heading : null,
    nav: typeof p.nav_status === 'number' ? p.nav_status : null,
    type: p.type, flag: p.flag, dest: p.destination || '', eta: p.eta || '',
    imo: p.imo, callsign: p.callsign, length: p.length, beam: p.beam, draught: p.draught,
    posAt: p.position_at || p.seen || null, seen: p.seen || null, near: p.near || '',
    particulars: p.particulars || null, kind: p.kind,
  };
}
async function searchVessels(q) {
  // رقم ٧ خانات = احتمال IMO. المصدر بيديه لمفاتيح الشركاء بس، فلو اترفض
  // بنرجع ندور بيه كبادئة MMSI بدل ما نقول مفيش نتيجة.
  if (/^\d{7}$/.test(q)) {
    try {
      const j = await api('/v1/vessels', { imo: q, kind: 'vessel' }, 60000);
      const list = ((j && j.features) || []).map(norm);
      if (list.length) return list;
    } catch (e) { /* مفيش تصريح IMO — بنكمل بحث عادي */ }
  }
  const j = await api('/v1/vessels', { q: q, kind: 'vessel' }, 60000);
  return ((j && j.features) || []).map(norm);
}
async function getVessel(mmsi) {
  const j = await api('/v1/vessels/' + encodeURIComponent(mmsi), null, 45000);
  return j ? norm(j) : null;
}
async function areaVessels(bbox, maxAgeMoving) {
  const j = await api('/v1/vessels', {
    bbox: bbox.join(','), kind: 'vessel',
    max_age_moving: maxAgeMoving || null,
  }, 60000);
  return ((j && j.features) || []).map(norm);
}
async function getTrack(mmsi) {
  const j = await api('/v1/vessels/' + encodeURIComponent(mmsi) + '/track', { limit: 500 }, 120000);
  return j || null;
}
async function loadPorts() {
  if (S.ports) return S.ports;
  const r = await fetch('data/ports.json', { cache: 'no-cache' });
  const j = await r.json();
  S.ports = j.ports;
  S.regions = j.regions;
  return S.ports;
}
async function loadOfficial() {
  if (S.official) return S.official;
  try {
    const r = await fetch('data/official.json?t=' + Math.floor(Date.now() / 300000), { cache: 'no-cache' });
    if (!r.ok) return null;
    S.official = await r.json();
    return S.official;
  } catch (e) { return null; }
}
function portById(id) { return (S.ports || []).find((p) => p.id === id); }
function regionBboxFor(port) {
  if (port.region && S.regions && S.regions[port.region]) return S.regions[port.region].bbox;
  return bboxAround(port, 3);
}
function bboxAround(port, d) {
  return [Math.max(-89, port.lat - d), port.lon - d, Math.min(89, port.lat + d), port.lon + d];
}

/* مطابقة وجهة المركب مع الميناء (بدون تخمين: لازم اسم الميناء يظهر ككلمة) */
function destMatches(dest, port) {
  if (!dest) return false;
  const d = String(dest).toUpperCase().replace(/[^A-Z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!d) return false;
  const tokens = d.split(' ');
  const compact = d.replace(/ /g, '');
  for (const alias of port.aliases || []) {
    const a = alias.toUpperCase();
    if (a.includes(' ')) { if (d.includes(a)) return true; continue; }
    if (tokens.includes(a)) return true;
    if (a.length >= 4 && compact.includes(a)) return true;
  }
  return false;
}
/* ETA اللي المركب بيذيعه: "MM-DD HH:MM" بتوقيت UTC */
function parseAisEta(s) {
  if (!s) return null;
  const m = String(s).trim().match(/^(\d{1,2})-(\d{1,2})\s+(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const now = new Date();
  let y = now.getUTCFullYear();
  const d = new Date(Date.UTC(y, Number(m[1]) - 1, Number(m[2]), Number(m[3]), Number(m[4])));
  if (d.getTime() < Date.now() - 45 * 86400000) {
    y += 1;
    return new Date(Date.UTC(y, Number(m[1]) - 1, Number(m[2]), Number(m[3]), Number(m[4])));
  }
  return d;
}
function etaText(s) {
  const d = parseAisEta(s);
  if (!d) return s ? String(s) : '—';
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getUTCDate()} ${AR_MONTHS[d.getUTCMonth()]} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())} UTC`;
}

/* ============================ التنقل ============================ */
function go(view, arg, push = true) {
  if (push && S.view) S.stack.push({ view: S.view, arg: S.arg });
  S.view = view; S.arg = arg;
  $('#backBtn').classList.toggle('hidden', S.stack.length === 0);
  if (S.map) { S.map.remove(); S.map = null; }
  clearTimeout(S.mapTimer);
  window.scrollTo(0, 0);
  if (view === 'home') renderHome();
  else if (view === 'results') renderResults(arg);
  else if (view === 'vessel') renderVessel(arg);
  else if (view === 'port') renderPort(arg);
  else if (view === 'about') renderAbout();
}
function back() {
  const prev = S.stack.pop();
  if (!prev) return false;
  S.view = prev.view; S.arg = prev.arg;
  $('#backBtn').classList.toggle('hidden', S.stack.length === 0);
  if (S.map) { S.map.remove(); S.map = null; }
  clearTimeout(S.mapTimer);
  window.scrollTo(0, 0);
  if (prev.view === 'home') renderHome();
  else if (prev.view === 'results') renderResults(prev.arg);
  else if (prev.view === 'vessel') renderVessel(prev.arg);
  else if (prev.view === 'port') renderPort(prev.arg);
  else if (prev.view === 'about') renderAbout();
  return true;
}
window.__shipBack = back;

/* ============================ الرئيسية ============================ */
const ICON_SEARCH = '<svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><circle cx="10.8" cy="10.8" r="6.6"/><path d="M15.7 15.7L20 20"/></svg>';
const ICON_SHIP = '<svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 16.6c1.4 1.1 2.8 1.1 4.2 0s2.8-1.1 4.2 0 2.8 1.1 4.2 0 2.8-1.1 3.4-.6"/><path d="M6.4 14V9.6h11.2V14"/><path d="M12 5.6v4"/></svg>';
const ICON_WARN = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M12 4.6l8.2 14.2H3.8z"/><path d="M12 10v3.6"/><circle cx="12" cy="16.3" r=".9" fill="currentColor" stroke="none"/></svg>';
const ICON_INFO = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="8.6"/><path d="M12 11v5.4"/><circle cx="12" cy="7.9" r="1" fill="currentColor" stroke="none"/></svg>';
const ICON_EMPTY = '<svg viewBox="0 0 24 24" width="34" height="34" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="M16 16l4.5 4.5"/><path d="M8.4 11h5.2"/></svg>';

function renderHome() {
  $('#hdrSub').textContent = 'بيانات AIS حقيقية';
  const egypt = (S.ports || []).filter((p) => ['alexandria', 'damietta', 'portsaid', 'suez', 'safaga', 'hurghada'].includes(p.id));
  const last = localStorage.getItem('sr.last') || '';
  $('#app').innerHTML = `
    <div class="search-box">
      ${ICON_SEARCH}
      <input id="q" type="search" inputmode="search" enterkeyhint="search" placeholder="اسم المركب أو رقم MMSI" value="${esc(last)}" autocomplete="off">
      <button id="goBtn">بحث</button>
    </div>
    <p class="tiny" style="margin:8px 2px 0">اكتب أول حروف الاسم بالإنجليزي زي ما هو مكتوب على المركب. البحث بيجيب المراكب اللي الشبكة سامعاها دلوقتي في العالم كله.</p>

    <div class="sect-title">مواني مصر <span class="src">— اضغط تشوف اللي في المينا</span></div>
    <div class="chips" id="portChips">
      ${egypt.map((p) => `<button class="chip" data-port="${esc(p.id)}">${esc(p.ar)}</button>`).join('')}
    </div>

    <div class="sect-title">أو</div>
    <button class="btn ghost wide" id="nearBtn" style="margin-bottom:12px">
      <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="3.2"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3"/></svg>
      المراكب حواليا
    </button>

    <div class="notice info">
      ${ICON_INFO}
      <div class="t">البيانات من شبكة <b>Open Waters AIS</b> المفتوحة (بتجمع AISHub ومستقبلات متطوعين). التغطية قوية في البحر المتوسط وأوروبا وآسيا، وضعيفة أو معدومة على السواحل المصرية — الشاشة بتقولك التغطية قبل ما تعتمد على أي رقم.</div>
    </div>

    <div class="card">
      <h3>التطبيق</h3>
      <div class="kv"><span class="k">النسخة</span><span class="v">${APP_VERSION}</span></div>
      <div class="kv"><span class="k">الأندرويد</span><span class="v"><a href="${APK_URL}">نزّل آخر APK</a></span></div>
      <p class="tiny" style="margin:10px 0 0">أول ما تفتح اللينك في كروم مفيش مشكلة للبحث، بس استخدم التطبيق لو عايز الإشعارات والخريطة على طول.</p>
    </div>`;

  const input = $('#q');
  const submit = () => {
    const q = input.value.trim();
    if (q.length < 2) { toast('اكتب حرفين على الأقل'); return; }
    localStorage.setItem('sr.last', q);
    go('results', q);
  };
  $('#goBtn').onclick = submit;
  input.onkeydown = (e) => { if (e.key === 'Enter') submit(); };
  document.querySelectorAll('#portChips .chip').forEach((b) => {
    b.onclick = () => go('port', b.dataset.port);
  });
  $('#nearBtn').onclick = nearby;
}

function nearby() {
  if (!navigator.geolocation) { toast('الجهاز مش بيدعم تحديد الموقع'); return; }
  toast('بجيب موقعك…');
  navigator.geolocation.getCurrentPosition(async (pos) => {
    const lat = pos.coords.latitude, lon = pos.coords.longitude;
    go('results', { near: true, lat, lon, q: 'المراكب حواليا' });
  }, () => toast('مش قادر أجيب موقعك — اسمح بالموقع للتطبيق'), { timeout: 12000 });
}

/* ============================ نتائج البحث ============================ */
function vesselRowHtml(v, extra) {
  const speed = v.sog == null ? 'سرعة مش معروفة' : (v.sog < 0.5 ? 'واقف' : `${fmt1(v.sog)} عقدة`);
  const bits = [];
  if (v.dest) bits.push('وجهته: ' + esc(v.dest));
  if (v.near) bits.push(esc(v.near));
  if (extra) bits.push(esc(extra));
  return `<button class="vrow" data-mmsi="${esc(v.mmsi)}">
    <span class="ico">${ICON_SHIP}</span>
    <span class="body">
      <span class="nm">${esc(v.name || 'بدون اسم')} ${v.flag ? `<span class="badge">${esc(v.flag)}</span>` : ''}</span>
      <span class="sub">${esc(shipTypeAr(v.type))}${v.length ? ' · ' + fmt0(v.length) + ' م' : ''} · ${esc(speed)}</span>
      <span class="meta">${bits.join(' · ') || 'مفيش تفاصيل'}<span>آخر إشارة ${esc(relTime(v.posAt))}</span></span>
    </span>
  </button>`;
}

async function renderResults(arg) {
  const near = arg && arg.near;
  const q = near ? 'المراكب حواليا' : String(arg);
  $('#hdrSub').textContent = near ? 'حواليك' : 'نتيجة البحث';
  $('#app').innerHTML = `
    <div class="spread" style="margin-bottom:12px">
      <div style="font-size:15px;font-weight:700">${esc(q)}</div>
      <button class="icon-btn" id="reload" aria-label="تحديث">
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><path d="M20 12a8 8 0 1 1-2.4-5.7"/><path d="M20 4.5V9h-4.5"/></svg>
      </button>
    </div>
    <div id="list"><div class="skel"></div><div class="skel"></div><div class="skel"></div></div>`;

  const load = async () => {
    const box = $('#list');
    box.innerHTML = '<div class="skel"></div><div class="skel"></div>';
    try {
      let list;
      if (near) {
        list = await areaVessels(bboxAround({ lat: arg.lat, lon: arg.lon }, 0.6), '6h');
        list = list.map((v) => Object.assign(v, { _d: haversineNm(arg.lat, arg.lon, v.lat, v.lon) }))
          .sort((a, b) => a._d - b._d);
      } else {
        list = await searchVessels(q);
      }
      if (!list.length) {
        box.innerHTML = `<div class="empty">${ICON_EMPTY}<b>مفيش مركب بالاسم ده دلوقتي</b>
          <p>البحث بيدور في المراكب اللي الشبكة سامعاها في آخر فترة. لو المركب في مياه مفيش فيها مستقبلات AIS (زي معظم السواحل المصرية) مش هيظهر — مش إنه مش موجود.</p></div>`;
        return;
      }
      box.innerHTML = list.map((v) => vesselRowHtml(v, near ? `${fmt1(v._d)} ميل منك` : '')).join('');
      box.querySelectorAll('.vrow').forEach((b) => {
        b.onclick = () => go('vessel', b.dataset.mmsi);
      });
    } catch (e) {
      box.innerHTML = `<div class="empty">${ICON_WARN}<b>مش قادر أجيب البيانات</b><p>${esc(e.message)}</p></div>`;
    }
  };
  $('#reload').onclick = () => { S.cache.clear(); load(); };
  load();
}

/* ============================ الخريطة ============================ */
const TILE_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const TILE_ATTR = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> · بيانات AIS: Open Waters AIS / AISHub';

function makeMap(id, lat, lon, zoom) {
  const m = L.map(id, {
    zoomControl: true, attributionControl: true, preferCanvas: true,
    worldCopyJump: true, center: [lat, lon], zoom: zoom || 11,
  });
  L.tileLayer(TILE_URL, { maxZoom: 17, attribution: TILE_ATTR }).addTo(m);
  return m;
}
function shipIcon(course) {
  const rot = (course == null ? 0 : course);
  return L.divIcon({
    className: 'ship-marker', iconSize: [34, 34], iconAnchor: [17, 17],
    html: `<svg viewBox="0 0 34 34" width="34" height="34" style="transform:rotate(${rot}deg)">
      <path d="M17 3.5l7.5 20-7.5-5-7.5 5z" fill="#2ec4b6" stroke="#062a2a" stroke-width="1.4" stroke-linejoin="round"/></svg>`,
  });
}
function portIcon() {
  return L.divIcon({
    className: 'port-marker', iconSize: [26, 26], iconAnchor: [13, 13],
    html: `<svg viewBox="0 0 26 26" width="26" height="26" fill="none" stroke="#f5a623" stroke-width="2.2" stroke-linecap="round">
      <circle cx="13" cy="13" r="8.5" fill="rgba(245,166,35,.15)"/><circle cx="13" cy="13" r="2" fill="#f5a623" stroke="none"/></svg>`,
  });
}

/* ============================ شاشة المركب ============================ */
async function renderVessel(mmsi) {
  $('#hdrSub').textContent = 'بيانات المركب';
  $('#app').innerHTML = `
    <div id="vbody"><div class="skel" style="height:40px"></div><div class="skel" style="height:300px"></div><div class="skel"></div></div>`;
  let v;
  try {
    v = await getVessel(mmsi);
  } catch (e) {
    $('#vbody').innerHTML = `<div class="empty">${ICON_WARN}<b>مش قادر أجيب المركب</b><p>${esc(e.message)}</p></div>`;
    return;
  }
  if (!v) {
    $('#vbody').innerHTML = `<div class="empty">${ICON_EMPTY}<b>مفيش بيانات للمركب ده</b>
      <p>الشبكة مش سامعة المركب ده دلوقتي. جرّب تحدّث بعد شوية أو دوّر باسمه تاني.</p></div>`;
    return;
  }
  const egyptPorts = (S.ports || []).filter((p) => ['alexandria', 'damietta', 'portsaid', 'suez', 'safaga', 'hurghada'].includes(p.id));
  const otherPorts = (S.ports || []).filter((p) => !egyptPorts.includes(p));
  const savedPort = localStorage.getItem('sr.port') || 'alexandria';
  const speed = v.sog == null ? null : v.sog;
  const p = v.particulars || {};
  const photo = p.image ? String(p.image) : '';

  $('#vbody').innerHTML = `
    <div class="vhead">
      <div style="flex:1;min-width:0">
        <h1>${esc(v.name || 'بدون اسم')}</h1>
        <div class="flag">${esc(shipTypeAr(v.type))}${v.flag ? ' · علم ' + esc(flagAr(v.flag)) : ''} · MMSI ${esc(v.mmsi)}</div>
      </div>
      <button class="icon-btn" id="vRefresh" aria-label="تحديث">
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><path d="M20 12a8 8 0 1 1-2.4-5.7"/><path d="M20 4.5V9h-4.5"/></svg>
      </button>
    </div>

    <div id="map"></div>

    <div class="grid2">
      <div class="stat"><div class="k">السرعة</div><div class="v">${speed == null ? '—' : (speed < 0.5 ? 'واقف' : fmt1(speed) + '<small>عقدة</small>')}</div></div>
      <div class="stat"><div class="k">الاتجاه</div><div class="v">${v.cog == null ? '—' : fmt0(v.cog) + '°'}</div></div>
      <div class="stat wide"><div class="k">الموقع</div><div class="v" style="font-size:14px">${esc(coordText(v.lat, v.lon))}</div></div>
      <div class="stat"><div class="k">آخر إشارة</div><div class="v" style="font-size:14px">${esc(relTime(v.posAt))}</div></div>
      <div class="stat"><div class="k">الحالة</div><div class="v" style="font-size:14px">${esc(NAV_AR[v.nav] || 'مش معلنة')}</div></div>
    </div>

    <div class="card" style="margin-top:12px">
      <h3>الوجهة اللي المركب بيعلنها</h3>
      <div class="kv"><span class="k">الوجهة</span><span class="v">${v.dest ? esc(v.dest) : 'مش معلنة'}</span></div>
      <div class="kv"><span class="k">وقت الوصول اللي بيذيعه</span><span class="v">${v.eta ? esc(etaText(v.eta)) : 'مش معلن'}</span></div>
      <p class="tiny" style="margin:8px 0 0">دي الحاجة اللي المركب نفسه بيبعتها في رسالة AIS — مش مضمونة، وكثير مراكب بتسيبها قديمة.</p>
    </div>

    <div class="card">
      <h3>وصوله لمينا تختاره</h3>
      <select class="pick" id="portPick">
        <optgroup label="مواني مصر">
          ${egyptPorts.map((pt) => `<option value="${esc(pt.id)}" ${pt.id === savedPort ? 'selected' : ''}>${esc(pt.ar)} — ${esc(pt.en)}</option>`).join('')}
        </optgroup>
        <optgroup label="مواني تانية">
          ${otherPorts.map((pt) => `<option value="${esc(pt.id)}" ${pt.id === savedPort ? 'selected' : ''}>${esc(pt.ar)} — ${esc(pt.en)}</option>`).join('')}
        </optgroup>
      </select>
      <div id="etaBox"></div>
    </div>

    <div class="card">
      <h3>تفاصيل المركب</h3>
      <div class="kv"><span class="k">IMO</span><span class="v">${v.imo ? esc(v.imo) : '—'}</span></div>
      <div class="kv"><span class="k">إشارة النداء</span><span class="v">${v.callsign ? esc(v.callsign) : '—'}</span></div>
      <div class="kv"><span class="k">الطول × العرض</span><span class="v">${v.length ? fmt0(v.length) + ' × ' + fmt0(v.beam || 0) + ' م' : '—'}</span></div>
      <div class="kv"><span class="k">الغاطس</span><span class="v">${v.draught ? fmt1(v.draught) + ' م' : '—'}</span></div>
      ${p.year_built ? `<div class="kv"><span class="k">سنة البناء</span><span class="v">${esc(p.year_built)}</span></div>` : ''}
      ${p.gross_tonnage ? `<div class="kv"><span class="k">الحمولة الإجمالية</span><span class="v">${fmt0(p.gross_tonnage)} GT</span></div>` : ''}
      ${p.deadweight ? `<div class="kv"><span class="k">الحمولة الساكنة</span><span class="v">${fmt0(p.deadweight)} DWT</span></div>` : ''}
      ${p.ship_type ? `<div class="kv"><span class="k">النوع</span><span class="v">${esc(p.ship_type)}</span></div>` : ''}
      ${v.near ? `<div class="kv"><span class="k">أقرب مكان</span><span class="v">${esc(v.near)}</span></div>` : ''}
    </div>

    ${photo ? `<div class="card"><h3>صورة المركب</h3>
      <img class="photo" id="vPhoto" src="${esc(photo)}" alt="" loading="lazy">
      <p class="tiny" style="margin:7px 0 0">الصورة من ويكيميديا كومنز — مش صورة حية.</p></div>` : ''}

    <div class="card">
      <h3>مسار آخر ٢٤ ساعة</h3>
      <button class="btn ghost wide" id="trackBtn">اعرض المسار على الخريطة</button>
      <p class="tiny" style="margin:8px 0 0">المسار ده من الإشارات اللي الشبكة سمعتها — ممكن يكون فيه فراغات لو المركب كان بعيد عن أي مستقبل.</p>
    </div>`;

  const img = $('#vPhoto');
  if (img) img.onerror = () => { img.parentElement.remove(); };

  const map = makeMap('map', v.lat, v.lon, 11);
  S.map = map;
  L.marker([v.lat, v.lon], { icon: shipIcon(v.cog) }).addTo(map);
  const etaBox = $('#etaBox');

  const drawEta = () => {
    const port = portById($('#portPick').value);
    if (!port) return;
    localStorage.setItem('sr.port', port.id);
    const dist = haversineNm(v.lat, v.lon, port.lat, port.lon);
    let etaHtml;
    if (speed == null) {
      etaHtml = `<div class="big">مش معروف</div><div class="muted">المركب مش بيبعت سرعته دلوقتي، فمفيش تقدير.</div>`;
    } else if (speed < 0.5) {
      etaHtml = `<div class="big">واقف</div><div class="muted">السرعة أقل من نصف عقدة — مفيش تقدير وصول وهو واقف.</div>`;
    } else {
      const hours = dist / speed;
      const arrive = new Date(Date.now() + hours * 3600000);
      etaHtml = `<div class="big">${durText(hours)}</div>
        <div class="muted">يوصل حوالي ${clockLocal(arrive.toISOString())} يوم ${AR_DAYS[arrive.getDay()]} ${dateLocal(arrive.toISOString())} بتوقيتك</div>`;
    }
    etaBox.innerHTML = `
      <div class="eta-box">
        <div class="lbl">المسافة للميناء (خط مستقيم)</div>
        <div style="font-size:17px;font-weight:700;margin-bottom:10px">${fmt1(dist)} ميل بحري</div>
        <div class="lbl">تقدير وقت الوصول مننا</div>
        ${etaHtml}
        <p class="tiny" style="margin:10px 0 0">ده تقدير مننا: مسافة الخط المستقيم من آخر موقع AIS ÷ السرعة الحالية. مش مسار المركب الحقيقي، ومش وقت الوصول اللي المركب بيعلنه.</p>
      </div>`;
    // خط من المركب للمينا
    if (map._line) map.removeLayer(map._line);
    map._line = L.polyline([[v.lat, v.lon], [port.lat, port.lon]], {
      color: '#f5a623', weight: 1.6, dashArray: '5 6', opacity: 0.85,
    }).addTo(map);
    L.marker([port.lat, port.lon], { icon: portIcon() }).addTo(map);
    map.fitBounds([[v.lat, v.lon], [port.lat, port.lon]], { padding: [34, 34] });
  };
  $('#portPick').onchange = drawEta;
  drawEta();

  $('#vRefresh').onclick = async () => {
    S.cache.clear();
    try {
      const fresh = await getVessel(mmsi);
      if (!fresh) { toast('المركب مش مسموع دلوقتي'); return; }
      toast('اتحدّث ' + relTime(fresh.posAt));
      const keep = S.stack.slice();
      S.stack = keep;
      S.view = 'vessel'; S.arg = mmsi;
      if (S.map) { S.map.remove(); S.map = null; }
      renderVessel(mmsi);
    } catch (e) { toast(e.message); }
  };

  $('#trackBtn').onclick = async (ev) => {
    const btn = ev.currentTarget;
    btn.disabled = true; btn.textContent = 'بجيب المسار…';
    try {
      const tr = await getTrack(mmsi);
      const coords = tr && tr.geometry && tr.geometry.coordinates;
      if (!coords || coords.length < 2) {
        btn.textContent = 'مفيش مسار مسجل';
        toast('الشبكة مسجلتش مسار للمركب ده في آخر ٢٤ ساعة');
        return;
      }
      const line = coords.map((c) => [c[1], c[0]]);
      L.polyline(line, { color: '#4a9ff5', weight: 2.4, opacity: 0.9 }).addTo(map);
      map.fitBounds(L.latLngBounds(line), { padding: [30, 30] });
      btn.textContent = `المسار معروض (${coords.length} نقطة)`;
    } catch (e) {
      btn.disabled = false; btn.textContent = 'اعرض المسار على الخريطة';
      toast(e.message);
    }
  };
}

/* ============================ شاشة المينا ============================ */
function renderPort(portId) {
  const port = portById(portId);
  if (!port) { go('home'); return; }
  $('#hdrSub').textContent = port.en;
  S.portState = { id: port.id, tab: 'in', data: null };
  $('#app').innerHTML = `
    <div class="spread" style="margin-bottom:10px">
      <div>
        <div style="font-size:19px;font-weight:800">مينا ${esc(port.ar)}</div>
        <div class="tiny">${esc(port.en)} · ${esc(port.locode)}</div>
      </div>
      <button class="icon-btn" id="pRefresh" aria-label="تحديث">
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><path d="M20 12a8 8 0 1 1-2.4-5.7"/><path d="M20 4.5V9h-4.5"/></svg>
      </button>
    </div>
    <div id="map" class="port"></div>
    <div id="pCoverage"></div>
    <div class="tabs">
      <button data-tab="in" class="on">في المينا <span class="n" id="nIn"></span></button>
      <button data-tab="exp">متوقع دخولها <span class="n" id="nExp"></span></button>
    </div>
    <div id="pBody"><div class="skel"></div><div class="skel"></div></div>`;

  const map = makeMap('map', port.lat, port.lon, 11);
  S.map = map;
  L.marker([port.lat, port.lon], { icon: portIcon() }).addTo(map);
  L.circle([port.lat, port.lon], {
    radius: port.radius_nm * 1852, color: '#2ec4b6', weight: 1, fillColor: '#2ec4b6', fillOpacity: 0.07,
  }).addTo(map);
  if (S.mapTimer) clearTimeout(S.mapTimer);

  const paint = () => {
    const st = S.portState;
    const d = st.data;
    const body = $('#pBody');
    if (!d) return;
    if (d.error) {
      body.innerHTML = `<div class="empty">${ICON_WARN}<b>مش قادر أجيب بيانات المينا</b><p>${esc(d.error)}</p></div>`;
      return;
    }
    if (st.tab === 'in') {
      let html = '';
      if (d.inPort.length) {
        html += `<div class="sect-title">مراكب جوه نطاق المينا <span class="src">— من AIS</span></div>`;
        html += d.inPort.map((v) => vesselRowHtml(v, `${fmt1(v._d)} ميل من مركز المينا`)).join('');
      } else {
        html += `<div class="empty">${ICON_EMPTY}<b>مفيش مراكب مسموعة جوه نطاق المينا دلوقتي</b>
          <p>${d.regionCount === 0
            ? 'المصدر مش سامع أي مركب في المنطقة كلها دلوقتي — يعني المشكلة تغطية، مش إن المينا فاضي.'
            : `المصدر سامع ${d.regionCount} مركب في المنطقة بس مفيش ولا واحد جوه ${port.radius_nm} ميل من المينا.`}</p></div>`;
      }
      if (d.official) html += officialHtml(d.official, 'berthed');
      body.innerHTML = html;
    } else {
      let html = '';
      if (d.expected.length) {
        html += `<div class="sect-title">مراكب معلنة إنها رايحة المينا <span class="src">— وجهتها في AIS</span></div>`;
        html += d.expected.map((v) => vesselRowHtml(v,
          `${fmt1(v._d)} ميل · ${v._etaText}`)).join('');
      } else {
        html += `<div class="empty">${ICON_EMPTY}<b>مفيش مراكب معلنة إنها رايحة ${esc(port.ar)}</b>
          <p>${d.regionCount === 0
            ? 'المصدر مش سامع أي مركب في المنطقة، فمفيش حد نقدر نعرف وجهته.'
            : 'مفيش مركب في النطاق اللي بنبص فيه كاتب اسم المينا في خانة الوجهة. مابنخمنش إن مركب رايح المينا من غير ما يعلنها.'}</p></div>`;
      }
      if (d.official) html += officialHtml(d.official, 'expected');
      body.innerHTML = html;
    }
    body.querySelectorAll('.vrow').forEach((b) => { b.onclick = () => go('vessel', b.dataset.mmsi); });
  };

  const officialHtml = (off, kind) => {
    const terms = (off.terminals || []).filter((t) => t.port_id === port.id);
    if (!terms.length) return '';
    let rows = '';
    let any = false;
    terms.forEach((t) => {
      const list = (kind === 'berthed' ? t.berthed : t.expected) || [];
      if (!list.length) return;
      any = true;
      rows += `<tr><td colspan="4" style="padding-top:12px;color:var(--sea);font-weight:700;font-size:12.5px">${esc(t.name_ar)}</td></tr>`;
      list.forEach((v) => {
        const t1 = kind === 'berthed'
          ? (v.atb ? `على الرصيف ${esc(v.atb)}` : (v.eta ? `متوقع ${esc(v.eta)}` : '—'))
          : (v.eta ? esc(v.eta) : '—');
        const t2 = kind === 'berthed' ? (v.etc ? esc(v.etc) : '—') : (v.agent ? esc(v.agent) : '—');
        rows += `<tr><td class="nm">${esc(v.name)}</td><td class="t">${esc(v.line || '')}</td><td class="t">${t1}</td><td class="t">${t2}</td></tr>`;
      });
    });
    if (!any) return '';
    return `<div class="sect-title">${kind === 'berthed' ? 'جدول الأرصفة الرسمي' : 'الجدول الرسمي للمتوقع'}
        <span class="src">— ${esc(off.source.name_ar)}</span></div>
      <div class="card" style="padding:8px 10px">
        <table class="off">
          <thead><tr><th>المركب</th><th>الخط</th><th>${kind === 'berthed' ? 'الرصيف' : 'الوصول'}</th><th>${kind === 'berthed' ? 'متوقع يخلص' : 'الوكيل'}</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
        <p class="tiny" style="margin:9px 0 0">القايمة دي من صفحة الشركة المشغلة للمحطة، آخر تحديث ${esc(off.generated_at ? relTime(off.generated_at) : '—')} (بنقراها كل نص ساعة). المواعيد فيها بتوقيت الميناء.</p>
      </div>`;
  };

  const load = async () => {
    const st = S.portState;
    $('#pBody').innerHTML = '<div class="skel"></div><div class="skel"></div>';
    try {
      const region = regionBboxFor(port);
      const [portList, regionList, off] = await Promise.all([
        areaVessels(bboxAround(port, 0.5), '12h').catch(() => []),
        areaVessels(region, '3h').catch(() => []),
        port.official ? loadOfficial() : Promise.resolve(null),
      ]);
      const inPort = portList
        .map((v) => Object.assign(v, { _d: haversineNm(port.lat, port.lon, v.lat, v.lon) }))
        .filter((v) => v._d <= port.radius_nm)
        .sort((a, b) => a._d - b._d);
      const inIds = new Set(inPort.map((v) => v.mmsi));
      const expected = regionList
        .filter((v) => !inIds.has(v.mmsi) && destMatches(v.dest, port))
        .map((v) => {
          const d = haversineNm(port.lat, port.lon, v.lat, v.lon);
          const hours = (v.sog != null && v.sog > 0.5) ? d / v.sog : null;
          const etaD = parseAisEta(v.eta);
          return Object.assign(v, {
            _d: d, _hours: hours, _etaD: etaD,
            _etaText: etaD ? 'معلن ' + etaText(v.eta) : (hours ? 'تقديرنا ' + durText(hours) : 'مفيش وقت معلن'),
          });
        })
        .sort((a, b) => {
          const av = a._etaD ? a._etaD.getTime() : Infinity;
          const bv = b._etaD ? b._etaD.getTime() : Infinity;
          if (av !== bv) return av - bv;
          return a._d - b._d;
        });

      st.data = { inPort, expected, regionCount: regionList.length, official: off, error: null };
      $('#nIn').textContent = String(inPort.length);
      $('#nExp').textContent = String(expected.length);

      // التغطية
      const cov = $('#pCoverage');
      if (regionList.length === 0) {
        cov.innerHTML = `<div class="notice">${ICON_WARN}<div class="t"><b>تغطية AIS ضعيفة/معدومة هنا.</b> المصدر المجاني مش سامع ولا مركب في ${esc(S.regions[port.region] ? S.regions[port.region].name_ar : 'النطاق حوالين المينا')} دلوقتي. اللي تحت جاي من الجداول الرسمية بس — مفيش مواقع حية.</div></div>`;
      } else {
        cov.innerHTML = `<div class="notice info">${ICON_INFO}<div class="t">المصدر سامع <b>${regionList.length}</b> مركب في ${esc(S.regions[port.region] ? S.regions[port.region].name_ar : 'النطاق حوالين المينا')}، و<b>${portList.length}</b> مركب في نطاق ${port.radius_nm} ميل من المينا. آخر تحديث ${clockLocal(new Date().toISOString())}.</div></div>`;
      }

      // خريطة المراكب
      if (S.map) {
        S.map.eachLayer((l) => { if (l.options && l.options._vessel) S.map.removeLayer(l); });
        inPort.forEach((v) => {
          const mk = L.marker([v.lat, v.lon], { icon: shipIcon(v.cog) }).addTo(S.map);
          mk.options._vessel = true;
          mk.bindPopup(`${esc(v.name || v.mmsi)}`);
          mk.on('click', () => go('vessel', v.mmsi));
        });
        expected.forEach((v) => {
          const mk = L.circleMarker([v.lat, v.lon], {
            radius: 4, color: '#f5a623', weight: 1.4, fillColor: '#f5a623', fillOpacity: 0.5, _vessel: true,
          }).addTo(S.map);
          mk.on('click', () => go('vessel', v.mmsi));
        });
      }
      paint();
    } catch (e) {
      st.data = { error: e.message, inPort: [], expected: [], regionCount: 0, official: null };
      paint();
    }
  };

  document.querySelectorAll('.tabs button').forEach((b) => {
    b.onclick = () => {
      document.querySelectorAll('.tabs button').forEach((x) => x.classList.remove('on'));
      b.classList.add('on');
      S.portState.tab = b.dataset.tab;
      paint();
    };
  });
  $('#pRefresh').onclick = () => { S.cache.clear(); load(); };
  load();
}

/* ============================ عن التطبيق ============================ */
function renderAbout() {
  $('#hdrSub').textContent = 'المصادر والحدود';
  $('#app').innerHTML = `
    <div class="card">
      <h3>البيانات جاية منين</h3>
      <p style="margin:0 0 10px;font-size:13.5px;line-height:1.75">
        كل المواقع والسرعات والوجهات جاية من <b>Open Waters AIS</b> — شبكة مفتوحة بتجمع رسائل AIS من
        مستقبلات متطوعين ومن AISHub وغيرها. بنقرا منها مباشرة من غير مفتاح ولا حساب، والاستخدام الشخصي مجاني.
      </p>
      <div class="kv"><span class="k">حدود القراءة</span><span class="v">٢٠ طلب/دقيقة · مساحة ١٠٠ درجة²</span></div>
      <div class="kv"><span class="k">قوائم الأرصفة</span><span class="v">شركة الإسكندرية للحاويات (ACCH)</span></div>
      <div class="kv"><span class="k">الخريطة</span><span class="v">OpenStreetMap</span></div>
    </div>

    <div class="card">
      <h3>التغطية — اقرا ده قبل ما تعتمد على رقم</h3>
      <p style="margin:0;font-size:13.5px;line-height:1.75">
        AIS راديو VHF، مداه ٣٠–٤٠ ميل من المستقبل. الشبكات المجانية بتعتمد على مستقبلات متطوعين،
        ومفيش مستقبلات كفاية على السواحل المصرية — خصوصًا البحر الأحمر (السويس، بورسعيد، سفاجا، الغردقة).
        يعني مركب واقف في مينا مصري ممكن ميبانش خالص. الشاشة بتقولك التغطية في كل مينا، ومابنخمنش موقع
        ولا وصول لما مفيش بيانات.
      </p>
    </div>

    <div class="card">
      <h3>تقدير الوصول</h3>
      <p style="margin:0;font-size:13.5px;line-height:1.75">
        الرقم اللي بنحسبه = مسافة الخط المستقيم من آخر موقع ÷ السرعة الحالية. ده <b>تقدير</b>، مش مسار
        المركب الحقيقي ومش وقت الوصول اللي المركب بيعلنه (ده معروض لوحده في صفحة المركب).
      </p>
    </div>

    <div class="card">
      <h3>التطبيق</h3>
      <div class="kv"><span class="k">النسخة</span><span class="v">${APP_VERSION}</span></div>
      <div class="kv"><span class="k">تنزيل APK</span><span class="v"><a href="${APK_URL}">اضغط هنا</a></span></div>
      <p class="tiny" style="margin:10px 0 0">لو التطبيق مفتوح عندك وسمعت إن فيه نسخة جديدة، نزّل الـ APK وثبته فوق القديم — بيحتفظ بالإعدادات.</p>
    </div>`;
}

/* ============================ التشغيل ============================ */
async function boot() {
  $('#backBtn').onclick = back;
  $('#aboutBtn').onclick = () => go('about');
  try {
    await loadPorts();
  } catch (e) {
    $('#app').innerHTML = `<div class="empty">${ICON_WARN}<b>مش قادر أحمّل بيانات المواني</b><p>${esc(e.message)}</p></div>`;
    return;
  }
  S.view = 'home';
  renderHome();
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
}
boot();
