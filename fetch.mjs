// Wazaef Radar collector. Runs in GitHub Actions every 5 minutes.
// No dependencies (Node 20+). Each source is isolated: one failing never breaks the others.
// رادار وظائف: بيجمع الوظائف ويكتبها في data/*.json
import fs from 'node:fs';
import crypto from 'node:crypto';

const UA = 'WazaefRadarBot/1.0 (+personal job aggregator; links back to originals)';
const KEEP_DAYS = 45;
const NOW = new Date();
const LOC = JSON.parse(fs.readFileSync(new URL('./egypt-locations.json', import.meta.url), 'utf8'));
fs.mkdirSync('data', { recursive: true });

// ---------- helpers ----------
export const norm = (s = '') => String(s).toLowerCase()
  .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
  .replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه')
  .replace(/[\u0660-\u0669]/g, d => String(d.charCodeAt(0) - 0x660))
  .replace(/[^a-z0-9\u0600-\u06FF ]+/g, ' ').replace(/\s+/g, ' ').trim();
const sleep = ms => new Promise(r => setTimeout(r, ms));
const hash = s => crypto.createHash('sha1').update(s).digest('hex').slice(0, 12);
const decode = s => s.replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n)).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
const strip = s => decode(decode(s)).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
const readJSON = (p, d) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return d; } };

// robots.txt (simple: User-agent * Disallow prefixes)
const robotsCache = {};
async function allowed(url) {
  const u = new URL(url);
  if (!(u.origin in robotsCache)) {
    try {
      const r = await get(u.origin + '/robots.txt', { robots: false, timeout: 8000 });
      const rules = []; let star = false;
      for (const line of r.text.split('\n')) {
        const m = line.split('#')[0].trim().match(/^(user-agent|disallow)\s*:\s*(.*)$/i);
        if (!m) continue;
        if (m[1].toLowerCase() === 'user-agent') star = m[2].trim() === '*';
        else if (star && m[2].trim()) rules.push(m[2].trim());
      }
      robotsCache[u.origin] = rules;
    } catch { robotsCache[u.origin] = []; }
  }
  return !robotsCache[u.origin].some(p => u.pathname.startsWith(p));
}
async function get(url, { headers = {}, timeout = 20000, retries = 2, robots = true } = {}) {
  if (robots && !(await allowed(url))) throw new Error('blocked by robots.txt');
  let err;
  for (let i = 0; i <= retries; i++) {
    try {
      const ac = new AbortController(); const t = setTimeout(() => ac.abort(), timeout);
      const res = await fetch(url, { headers: { 'User-Agent': UA, ...headers }, signal: ac.signal, redirect: 'follow' });
      clearTimeout(t);
      if (res.status === 304) return { status: 304, text: '' };
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return { status: res.status, text: await res.text(), headers: res.headers };
    } catch (e) { err = e; await sleep(1500 * (i + 1)); }
  }
  throw err;
}

// ---------- location matching ----------
const aliasList = [];
for (const g of LOC.govs) {
  for (const a of [g.ar, g.en, ...g.al]) aliasList.push({ k: norm(a), g: g.s, a: null });
  for (const [s, ar, en, al] of g.areas) for (const a of [ar, en, ...al]) aliasList.push({ k: norm(a), g: g.s, a: s });
}
aliasList.sort((x, y) => (y.a ? 1 : 0) - (x.a ? 1 : 0) || y.k.length - x.k.length);
export function matchLoc(text) {
  const t = ' ' + norm(text) + ' ';
  for (const x of aliasList) if (x.k.length > 2 && t.includes(' ' + x.k + ' ')) return { g: x.g, a: x.a };
  return { g: null, a: null };
}

// ---------- classification (keyword heuristics) ----------
const CATS = [
  ['acc', /محاسب|حسابات|accountant|accounting|financ|مالي|auditor|مراجع/],
  ['eng', /مهندس|engineer|engineering|مساح|autocad|civil|mechanical|electrical|site engineer/],
  ['sales', /مبيعات|sales|مندوب|بيع|business development|account executive/],
  ['admin', /سكرتار|secretary|admin|اداري|ادارية|receptionist|استقبال|assistant|office/],
  ['it', /developer|programmer|software|it support|network|data|مبرمج|web|devops|qa|ui|ux|دعم فني/],
  ['hr', /\bhr\b|human resources|موارد بشريه|recruit|talent|استقطاب/],
  ['mkt', /marketing|تسويق|social media|content|seo|graphic|designer|مصمم/],
  ['cs', /customer service|call center|خدمه عملاء|customer support|كول سنتر/],
  ['med', /طبيب|صيدل|pharmac|nurse|تمريض|doctor|medical|dentist|اسنان/],
  ['log', /logistic|warehouse|supply chain|مخازن|مشتريات|procurement|purchas|driver|سائق|مخزن/]
];
export function classify(title, text = '') {
  const t = norm(title), all = norm(title + ' ' + text);
  const cat = (CATS.find(([, re]) => re.test(t)) || CATS.find(([, re]) => re.test(all)) || ['other'])[0];
  let type = 'full';
  if (/remote|عن بعد|ريموت|work from home|wfh|من المنزل|من البيت|hybrid/.test(all)) type = 'remote';
  else if (/part time|part-time|دوام جزئي|بدوام جزئي|بارت تايم|نص يوم|نصف يوم/.test(all)) type = 'part';
  else if (/intern\b|internship|تدريب|متدرب|trainee/.test(all)) type = 'intern';
  else if (/freelanc|فريلانس|فري لانس|عمل حر|مشروع واحد/.test(all)) type = 'free';
  else if (/contract|temporary|seasonal|عقد|مؤقت|موسمي/.test(all)) type = 'contract';
  let level = null;
  if (/fresh|graduate|حديث التخرج|خريج|student|طالب|intern|trainee/.test(all)) level = 'grad';
  else if (/junior|مبتدئ|entry/.test(t)) level = 'junior';
  else if (/head|director|vp|chief|رئيس قطاع|مدير عام|executive/.test(t)) level = 'exec';
  else if (/manager|مدير|lead|رئيس|supervisor|مشرف/.test(t)) level = 'mgr';
  else if (/senior|اول|سنيور|specialist|اخصائي/.test(t)) level = 'mid';
  let exp = null;
  const m = all.match(/(\d{1,2})\s*(?:-|الي|to)?\s*(\d{1,2})?\s*(?:years|year|سنوات|سنه|سنين)/);
  if (m) exp = [+m[1], m[2] ? +m[2] : +m[1]];
  return { cat, type, level, exp };
}

const job = o => {
  const loc = matchLoc(o.loc || o.title);
  const cl = classify(o.title, o.snippet || '');
  const key = norm(o.title) + '|' + norm(o.company || '') + '|' + (loc.a || loc.g || '');
  return { id: hash(o.company ? key : o.source + o.url), t: o.title.trim(), c: (o.company || '').trim(), g: loc.g, a: loc.a, ty: cl.type, lv: cl.level, ex: cl.exp, cat: cl.cat, d: o.date, s: (o.snippet || '').slice(0, 200), u: o.url, src: [o.source] };
};

// ---------- sources ----------
const sources = {};

// Blogger RSS: hiremenowinegypt
sources.hiremenow = async () => {
  const r = await get('https://hiremenowinegypt.blogspot.com/feeds/posts/default?alt=rss&max-results=40');
  const out = [];
  for (const it of r.text.split('<item>').slice(1)) {
    const g = tag => (it.match(new RegExp('<' + tag + '[^>]*>([\\s\\S]*?)</' + tag + '>')) || [])[1] || '';
    let title = strip(g('title')); const link = strip(g('link')); if (!title || !link) continue;
    const desc = strip(g('description'));
    let company = '';
    const m = title.match(/^(.*?)\s+(?:بشركة|فى شركة|في شركة|لدى|بمجموعة|بمؤسسة|بمصنع|بمستشفى|ب)\s*(.+)$/);
    if (m && m[1].length > 3) { company = m[2]; title = m[1]; }
    title = title.replace(/^(وظيفة|وظائف|مطلوب)\s+/, '');
    out.push(job({ title, company, loc: title + ' ' + desc.slice(0, 400), snippet: desc, url: link, date: new Date(strip(g('pubDate'))).toISOString(), source: 'HireMeNow' }));
  }
  return out;
};

// Wuzzuf: job sitemap only (job pages sit behind a bot challenge, so we never open them).
// Title/location come from the URL slug; the full details are on the original page.
sources.wuzzuf = async (state) => {
  const r = await get('https://wuzzuf.net/sitemap-job-1.xml', { headers: state.wuzzufEtag ? { 'If-None-Match': state.wuzzufEtag } : {}, timeout: 40000 });
  if (r.status === 304) return [];
  if (r.headers?.get('etag')) state.wuzzufEtag = r.headers.get('etag');
  const out = []; let n = 0;
  for (const m of r.text.matchAll(/<loc>([^<]+)<\/loc>\s*<lastmod>([^<]+)<\/lastmod>/g)) {
    if (n++ >= 400) break;
    const url = m[1]; const slug = (url.split('/jobs/p/')[1] || '').replace(/-egypt$/, '');
    const words = slug.split('-').slice(1); if (words.length < 2) continue;
    // location = trailing alias words (up to 2 rounds: area then governorate)
    let rest = words.slice(), loc = { g: null, a: null };
    for (let round = 0; round < 2; round++) {
      const j = ' ' + norm(rest.join(' ')); let best = null;
      for (const x of aliasList) if (x.k.length > 2 && j.endsWith(' ' + x.k) && (!best || x.k.length > best.k.length)) best = x;
      if (!best || rest.length - best.k.split(' ').length < 1) break;
      loc = { g: loc.g || best.g, a: loc.a || best.a }; rest = rest.slice(0, rest.length - best.k.split(' ').length);
    }
    const locWords = words.length - rest.length;
    const titleWords = words.slice(0, words.length - locWords);
    const title = titleWords.join(' ').replace(/\b\w/g, c => c.toUpperCase());
    out.push({ ...job({ title, company: '', loc: words.slice(-4).join(' '), url, date: new Date(m[2]).toISOString(), source: 'Wuzzuf' }), g: loc.g, a: loc.a, wz: 1 });
  }
  return out;
};

// Google Jobs via JSearch (RapidAPI). Few queries, each at most once per 24h.
// General job site: queries cover many professions. Edit the list in custom.json ("queries") without code.
const DEFAULT_QUERIES = ['وظائف محاسب في مصر', 'وظائف سكرتارية وإدارية في مصر', 'وظائف مهندس في مصر', 'وظائف مبيعات في مصر', 'وظائف خدمة عملاء في مصر', 'وظائف موارد بشرية في مصر', 'وظائف تسويق في مصر', 'developer jobs in Egypt'];
const queries = () => readJSON('custom.json', {}).queries || DEFAULT_QUERIES;
sources.jsearch = async (state) => {
  const key = process.env.RAPIDAPI_KEY; if (!key) throw new Error('RAPIDAPI_KEY not set (skipped)');
  state.jsearch ??= {};
  const due = queries().filter(q => !state.jsearch[q] || NOW - new Date(state.jsearch[q]) > 24 * 3600e3).slice(0, 1);
  const out = [];
  for (const q of due) {
    const r = await get('https://jsearch.p.rapidapi.com/search?' + new URLSearchParams({ query: q, page: '1', num_pages: '1', date_posted: 'week', country: 'eg' }), { headers: { 'X-RapidAPI-Key': key, 'X-RapidAPI-Host': 'jsearch.p.rapidapi.com' }, robots: false });
    state.jsearch[q] = NOW.toISOString();
    for (const j of JSON.parse(r.text).data || []) {
      const pub = (j.job_publisher || 'Google Jobs');
      out.push(job({ title: j.job_title, company: j.employer_name, loc: [j.job_city, j.job_state, j.job_country].filter(Boolean).join(' '), snippet: strip(j.job_description || ''), url: j.job_apply_link || j.job_google_link, date: j.job_posted_at_datetime_utc ? new Date(j.job_posted_at_datetime_utc).toISOString() : NOW.toISOString(), source: /linkedin/i.test(pub) ? 'LinkedIn' : 'Google Jobs' }));
    }
  }
  return out;
};

// Google Jobs via SerpApi (alternative to JSearch; only runs if SERPAPI_KEY is set). One query per run, each at most once per 24h.
sources.serpapi = async (state) => {
  const key = process.env.SERPAPI_KEY; if (!key) throw new Error('SERPAPI_KEY not set (skipped)');
  state.serp ??= {};
  const due = queries().filter(q => !state.serp[q] || NOW - new Date(state.serp[q]) > 24 * 3600e3).slice(0, 1);
  const out = [];
  for (const q of due) {
    const r = await get('https://serpapi.com/search.json?' + new URLSearchParams({ engine: 'google_jobs', q: q + ' Egypt', gl: 'eg', hl: 'ar', api_key: key }), { robots: false });
    state.serp[q] = NOW.toISOString();
    for (const j of JSON.parse(r.text).jobs_results || []) {
      const via = (j.via || 'Google Jobs').replace(/^(عبر|via)\s*/i, '');
      out.push(job({ title: j.title, company: j.company_name, loc: j.location || '', snippet: (j.description || '').slice(0, 300), url: j.apply_options?.[0]?.link || j.share_link || '', date: NOW.toISOString(), source: /linkedin/i.test(via) ? 'LinkedIn' : via }));
    }
  }
  return out;
};

// Public Telegram channels via the t.me/s/<channel> web preview (no login, no API key).
const TG_CHANNELS = [['Freejobs5', 'هنوظفك'], ['QenaLuxorJobs', 'وظائف صعيد مصر'], ['jobsforegyptian', 'وظايف يوميا'], ['egyincs', 'EgyINCS'], ['ACCBBABNG', 'وظائف مالية ومحاسبية'], ['wazaef_masr', 'وظائف مصر'], ['ForasnaVacancies', 'وظائف فرصنا'], ['wazaayfegy', 'وظائف.كوم'], ['shaghlana_masr_eg', 'شغلانة'], ['serascv_eg', 'سيراس'], ['egyworks', 'إيجينكس'], ['job_offer1', 'Job offers'], ['JobsInEG', 'فرص شغل'], ['Engineering_Jobs19', 'وظائف هندسية'], ['waza2ef', 'وظائف طنطا'], ['hrbanha', 'وظائف بنها'], ['egyterns', 'إيجينكس تدريب']];
sources.telegram = async () => {
  const cfg = readJSON('custom.json', {}); const chans = [...TG_CHANNELS, ...(cfg.telegram || []).map(c => [c, c])];
  const out = []; const errs = [];
  for (const [ch, label] of chans) {
    try {
      const r = await get('https://t.me/s/' + ch, { retries: 1 });
      for (const m of r.text.matchAll(/data-post="([^"]+)"[\s\S]*?<div class="tgme_widget_message_text[^>]*>([\s\S]*?)<\/div>[\s\S]*?datetime="([^"]+)"/g)) {
        const text = decode(m[2].replace(/<br\s*\/?>/g, '\n').replace(/<[^>]*>/g, '')).trim();
        const lines = text.split('\n').map(l => l.replace(/^[^\p{L}\p{N}]+/u, '').trim()).filter(l => l.length > 3);
        if (!lines.length || !/وظيف|فرص[ةه] عمل|مطلوب|للتعيين|تعيين|شاغر|hiring|vacanc|job/i.test(text)) continue;
        const co = (text.match(/^(.{2,40}?)\s+شركة\s*$/m) || [])[1] || '';
        out.push(job({ title: lines[0].slice(0, 90), company: co, loc: text.slice(0, 600), snippet: lines.slice(1).join(' ').slice(0, 200), url: 'https://t.me/' + m[1], date: new Date(m[3]).toISOString(), source: 'Telegram: ' + label }));
      }
    } catch (e) { errs.push(ch + ': ' + e.message); }
    await sleep(700);
  }
  if (errs.length && !out.length) throw new Error(errs.join('; '));
  return out;
};

// custom.json: add any RSS site without code. {"sites":[{"name":"X","type":"rss","url":"..."}]}
sources.custom = async () => {
  const cfg = readJSON('custom.json', { sites: [] }); const out = [];
  for (const s of cfg.sites || []) {
    if (s.type !== 'rss') continue;
    const r = await get(s.url);
    for (const it of r.text.split(/<item>|<entry>/).slice(1, 40)) {
      const g = t => (it.match(new RegExp('<' + t + '[^>]*>([\\s\\S]*?)</' + t + '>')) || [])[1] || '';
      const link = strip(g('link')) || (it.match(/<link[^>]*href="([^"]+)"/) || [])[1];
      const title = strip(g('title')); if (!title || !link) continue;
      out.push(job({ title, company: '', loc: title, snippet: strip(g('description') || g('summary')), url: link, date: new Date(strip(g('pubDate') || g('updated')) || NOW).toISOString(), source: s.name }));
    }
  }
  return out;
};

// ---------- schema.org JobPosting sources (egjobank, jobs-arab) ----------
// List page/sitemap -> new job URLs -> detail page JSON-LD. Only pages we have not stored yet are opened (max per run).
const knownUrls = () => new Set([...oldMap.values()].map(j => j.u));
function parseJobPosting(html) {
  for (const m of html.matchAll(/<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/g)) {
    try {
      const d = JSON.parse(m[1].replace(/^\uFEFF/, ''));
      for (const x of (Array.isArray(d) ? d : d['@graph'] || [d])) if (x && x['@type'] === 'JobPosting') return x;
    } catch {}
  }
  return null;
}
async function jsonldSource(name, urls, max = 20) {
  const known = knownUrls(), out = []; let opened = 0;
  for (const u of urls) {
    if (known.has(u.url) || opened >= max) continue;
    opened++;
    try {
      const r = await get(u.url, { retries: 0 }); const p = parseJobPosting(r.text); if (!p || !p.title) continue;
      const a = [].concat(p.jobLocation || [])[0]?.address || {};
      if (a.addressCountry && !/^(EG|Egypt|مصر)$/i.test(String(a.addressCountry.name || a.addressCountry))) continue;
      const loc = [a.addressLocality, a.addressRegion, a.streetAddress].filter(Boolean).join(' ');
      const desc = strip(p.description || '');
      const job1 = job({ title: strip(p.title), company: strip((p.hiringOrganization || {}).name || ''), loc: loc + ' ' + strip(p.title) + ' ' + desc.slice(0, 300), snippet: desc, url: u.url, date: new Date(p.datePosted || u.date || NOW).toISOString(), source: name });
      if (/PART/i.test(JSON.stringify(p.employmentType || ''))) job1.ty = 'part'; else if (/CONTRACT|TEMP/i.test(JSON.stringify(p.employmentType || ''))) job1.ty = 'contract'; else if (/INTERN/i.test(JSON.stringify(p.employmentType || ''))) job1.ty = 'intern';
      if (/remote/i.test(JSON.stringify(p.jobLocationType || ''))) job1.ty = 'remote';
      out.push(job1);
    } catch {}
    await sleep(500);
  }
  return out;
}
sources.egjobank = async () => {
  const urls = [];
  for (const p of ['https://egjobank.com/', 'https://egjobank.com/jobs']) {
    try { const r = await get(p); for (const m of r.text.matchAll(/href="(\/jobs\/[a-z0-9-]{20,})"/g)) { const u = 'https://egjobank.com' + m[1]; if (!urls.some(x => x.url === u)) urls.push({ url: u }); } } catch {}
  }
  if (!urls.length) throw new Error('no urls');
  return jsonldSource('بنك الوظائف', urls, 25);
};
sources.jobsarab = async () => {
  const urls = [];
  for (const p of ['https://www.jobs-arab.com/eg/', 'https://www.jobs-arab.com/eg/page/2/']) {
    try { const r = await get(p); for (const m of r.text.matchAll(/href="(https:\/\/www\.jobs-arab\.com\/eg\/jobs\/\d+\/)"/g)) if (!urls.some(x => x.url === m[1])) urls.push({ url: m[1] }); } catch {}
  }
  if (!urls.length) throw new Error('no urls');
  urls.sort((a, b) => parseInt(b.url.match(/jobs\/(\d+)/)[1]) - parseInt(a.url.match(/jobs\/(\d+)/)[1]));
  return jsonldSource('وظائف العرب', urls, 12);
};

// ---------- more fixed sources (v2) ----------
// Egyptian job blogs with public RSS. Digest posts (many jobs in one post) are skipped.
const RSS_SITES = [
  ['wzaeif', 'وظائف دوت كوم', 'https://www.wzaeif.com/feeds/posts/default?alt=rss&max-results=40'],
  ['shoghlanah', 'شغلانة', 'https://www.shoghlanah.com/feeds/posts/default?alt=rss&max-results=40'],
  ['egyptyjobs', 'إيجيبتي جوبز', 'https://www.egyptyjobs.com/feeds/posts/default?alt=rss&max-results=40'],
  ['egyjob', 'إيجي جوب', 'https://egyjob.net/feed'],
  ['tawzeefy', 'توظيفي', 'https://tawzeefy.com/feed'],
];
const DIGEST = /الأهرام|الاهرام|أهرام|اهرام|الأخبار|الاخبار|الجمهورية|الوطن|المصري اليوم|إعلانات الوظائف|اعلانات الوظائف|وظائف اليوم|وظائف متنوعة|فرص عمل متنوعة|مناقصات/;
for (const [key, label, url] of RSS_SITES) {
  sources[key] = async () => {
    const r = await get(url); const out = [];
    for (const it of r.text.split(/<item>/).slice(1, 41)) {
      const g = t => (it.match(new RegExp('<' + t + '[^>]*>([\\s\\S]*?)</' + t + '>')) || [])[1] || '';
      const title = strip(g('title')); const link = strip(g('link')); if (!title || !link || title.length < 8) continue;
      if (DIGEST.test(title) || (key !== 'egyjob' && !/وظيف|مطلوب|فرص|للتعيين|تعيين|شاغر|hiring|job|vacanc/i.test(title + ' ' + g('category')))) continue;
      if (/السعودية|السعودي|الإمارات|الامارات|الكويت|قطر|البحرين|الرياض|جدة|دبي|أبوظبي|الدمام|سلطنة عمان/.test(title) && !/مصر|القاهرة|الجيزة|الإسكندرية|جنيه/.test(title)) continue;
      const desc = strip(g('description') || g('content:encoded'));
      const m = title.match(/(?:شركة|لدى|بشركة|مجموعة|مستشفى|بنك|مصنع)\s+([^|\-–:،]{2,40}?)(?:\s+(?:في|فى|ب|\||-|–)|$)/);
      out.push(job({ title, company: m ? m[1].trim() : '', loc: title + ' ' + desc.slice(0, 300), snippet: desc, url: link, date: new Date(strip(g('pubDate')) || NOW).toISOString(), source: label }));
    }
    return out;
  };
}
// Tanqeeb Egypt: listing page -> job URLs (ItemList) -> schema.org JobPosting on each page.
sources.tanqeeb = async () => {
  const urls = [];
  for (const p of ['https://egypt.tanqeeb.com/s/jobs/jobs-in-egypt', 'https://egypt.tanqeeb.com/s/jobs/jobs-in-egypt?page=2']) {
    try { const r = await get(p); for (const m of r.text.matchAll(/"url":"(https:\\?\/\\?\/egypt\.tanqeeb\.com[^"]+?\.html)"/g)) { const u = m[1].replace(/\\\//g, '/'); if (!urls.some(x => x.url === u)) urls.push({ url: u }); } } catch {}
  }
  if (!urls.length) throw new Error('no urls');
  return jsonldSource('تنقيب', urls, 25);
};
// Company career boards that publish a public JSON API (no login). Only Egypt locations are kept.
const BOARDS = [
  ['ashby', 'thndr', 'Thndr'], ['greenhouse', 'jumia', 'Jumia'], ['workable', 'robusta', 'Robusta'],
];
const EG = /egypt|cairo|giza|alexandria|mansoura|مصر|القاهرة|الجيزة|الإسكندرية/i;
sources.boards = async () => {
  const out = []; const errs = [];
  for (const [kind, slug, name] of BOARDS) {
    try {
      if (kind === 'ashby') {
        const d = JSON.parse((await get('https://api.ashbyhq.com/posting-api/job-board/' + slug, { robots: false })).text);
        for (const j of d.jobs || []) { const loc = [j.location, ...(j.secondaryLocations || []).map(x => x.location)].join(' '); if (!EG.test(loc)) continue; out.push(job({ title: j.title, company: name, loc: loc + ' ' + j.title, snippet: j.department || '', url: j.jobUrl, date: new Date(j.publishedAt || NOW).toISOString(), source: name + ' (وظائف الشركة)' })); }
      } else if (kind === 'greenhouse') {
        const d = JSON.parse((await get('https://boards-api.greenhouse.io/v1/boards/' + slug + '/jobs', { robots: false })).text);
        for (const j of d.jobs || []) { const loc = (j.location || {}).name || ''; if (!EG.test(loc)) continue; out.push(job({ title: j.title, company: name, loc: loc + ' ' + j.title, snippet: '', url: j.absolute_url, date: new Date(j.updated_at || NOW).toISOString(), source: name + ' (وظائف الشركة)' })); }
      } else if (kind === 'workable') {
        const d = JSON.parse((await get('https://apply.workable.com/api/v1/widget/accounts/' + slug, { robots: false })).text);
        for (const j of d.jobs || []) { const loc = [j.city, j.state, j.country].filter(Boolean).join(' '); if (!EG.test(loc)) continue; out.push(job({ title: j.title, company: name, loc: loc + ' ' + j.title, snippet: strip(j.description || ''), url: j.url || j.shortlink, date: new Date(j.published_on || j.created_at || NOW).toISOString(), source: name + ' (وظائف الشركة)' })); }
      }
    } catch (e) { errs.push(slug + ': ' + e.message); }
    await sleep(500);
  }
  if (errs.length === BOARDS.length) throw new Error(errs.join('; '));
  return out;
};
// Remotive public API: remote jobs that accept candidates from Egypt (worldwide / EMEA / Africa / Middle East / Egypt).
sources.remotive = async () => {
  const d = JSON.parse((await get('https://remotive.com/api/remote-jobs?limit=150', { robots: false })).text);
  return (d.jobs || []).filter(j => /worldwide|anywhere|egypt|emea|africa|middle east|mena/i.test(j.candidate_required_location || '')).slice(0, 60)
    .map(j => { const x = job({ title: j.title, company: j.company_name, loc: 'remote', snippet: strip(j.description || '').slice(0, 300), url: j.url, date: new Date(j.publication_date || NOW).toISOString(), source: 'Remotive (عن بعد)' }); x.ty = 'remote'; return x; });
};

// ---------- main ----------
const shardName = d => 'data/jobs-' + d.slice(0, 7) + '.json';
const old = []; // existing jobs from the last 2 months
for (const d of [NOW, new Date(NOW - 31 * 864e5)]) { const f = shardName(d.toISOString()); if (fs.existsSync(f)) old.push(...readJSON(f, [])); }
const oldMap = new Map(old.map(j => [j.id, j]));
const firstRun = old.length === 0;
const state = readJSON('data/state.json', {});
const report = {};
const fresh = [];
for (const [name, fn] of Object.entries(sources)) {
  const t0 = Date.now();
  try { const list = await fn(state); report[name] = { ok: true, n: list.length, ms: Date.now() - t0, sample: list.slice(0, 3).map(j => j.t) }; fresh.push(...list); await sleep(800); }
  catch (e) { report[name] = { ok: false, error: String(e.message || e).slice(0, 120), ms: Date.now() - t0 }; }
}
const cutoff = NOW - KEEP_DAYS * 864e5;
const newJobs = [];
for (const j of fresh) {
  if (new Date(j.d) < cutoff) continue;
  const ex = oldMap.get(j.id);
  if (ex) { for (const s of j.src) if (!ex.src.includes(s)) ex.src.push(s); if (!ex.u && j.u) ex.u = j.u; continue; }
  if (j.wz) { delete j.wz; if (!firstRun) j.d = NOW.toISOString(); }  // Wuzzuf lastmod is a batch time: use first-seen time
  oldMap.set(j.id, j); newJobs.push(j);
}
let wzKept = 0;  // keep the feed balanced: Wuzzuf (titles only) is capped so other sources are not pushed out
const all = [...oldMap.values()].filter(j => new Date(j.d) >= cutoff).sort((a, b) => b.d.localeCompare(a.d)).filter(j => !(j.src[0] === 'Wuzzuf' && ++wzKept > 900)).slice(0, 2500);
const byMonth = {};
for (const j of all) (byMonth[j.d.slice(0, 7)] ??= []).push(j);
const months = Object.keys(byMonth).sort().reverse();
for (const m of months) fs.writeFileSync('data/jobs-' + m + '.json', JSON.stringify(byMonth[m]));
for (const f of fs.readdirSync('data')) { const m = f.match(/^jobs-(\d{4}-\d\d)\.json$/); if (m && !byMonth[m[1]]) fs.unlinkSync('data/' + f); }
// avoid a commit every 5 minutes when nothing changed: refresh metadata only on new jobs or hourly
const prevIdx = readJSON('data/index.json', null);
if (newJobs.length || !prevIdx || NOW - new Date(prevIdx.updated) > 3600e3) {
  fs.writeFileSync('data/index.json', JSON.stringify({ updated: NOW.toISOString(), shards: months.map(m => 'jobs-' + m + '.json'), total: all.length }));
  const stored = {}; for (const j of all) stored[j.src[0]] = (stored[j.src[0]] || 0) + 1;
  fs.writeFileSync('data/stats.json', JSON.stringify({ updated: NOW.toISOString(), total: all.length, new: newJobs.length, sources: report, stored }, null, 1));
}
fs.writeFileSync('data/state.json', JSON.stringify(state));
console.log(JSON.stringify({ total: all.length, new: newJobs.length, report }, null, 1));

// ---------- Telegram instant alerts ----------
const TG = process.env.TG_TOKEN, CHAT = process.env.TG_CHAT;
if (TG && CHAT && !firstRun && newJobs.length) {
  const kws = (process.env.ALERT_KEYWORDS || '').split(',').map(norm).filter(Boolean);
  const hit = newJobs.filter(j => !kws.length || kws.some(k => norm(j.t + ' ' + j.c + ' ' + j.s).includes(k))).slice(0, 10);
  const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const locName = j => { const g = LOC.govs.find(x => x.s === j.g); return g ? ((g.areas.find(a => a[0] === j.a) || [])[1] || g.ar) : ''; };
  for (const j of hit) {
    const text = '🆕 <b>' + esc(j.t) + '</b>\n' + [j.c, locName(j), j.src.join(' + ')].filter(Boolean).map(esc).join(' · ') + '\n<a href="' + esc(j.u) + '">قدّم الآن</a>';
    try { await fetch('https://api.telegram.org/bot' + TG + '/sendMessage', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chat_id: CHAT, text, parse_mode: 'HTML', disable_web_page_preview: true }) }); } catch (e) { console.log('telegram failed'); }
    await sleep(400);
  }
}
