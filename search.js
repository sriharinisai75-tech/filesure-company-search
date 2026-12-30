// Words that describe the legal form, with their short spellings
const LEGAL = { private: 'private', pvt: 'private', limited: 'limited', ltd: 'limited', llp: 'llp' };
const STATUS_ORDER = ['Active', 'Under Liquidation', 'Amalgamated', 'Strike Off'];

const clean = s => s.toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim();

// Split text into the name words and the legal form ("pvt ltd" = "private limited")
function parse(s) {
  const words = [], legal = [];
  for (const w of clean(s).split(' ').filter(Boolean)) {
    if (Object.hasOwn(LEGAL, w)) legal.push(LEGAL[w]);
    else if (legal.at(-1) === 'private' && 'limited'.startsWith(w)) legal.push('limited'); // "pvt lim"
    else words.push(w);
  }
  return { words, legal: legal.join(' ') };
}

// Edit distance; swapping two neighbouring letters counts as one mistake
function distance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i-1][j] + 1, d[i][j-1] + 1, d[i-1][j-1] + (a[i-1] !== b[j-1]));
      if (i > 1 && j > 1 && a[i-1] === b[j-2] && a[i-2] === b[j-1])
        d[i][j] = Math.min(d[i][j], d[i-2][j-2] + 1);
    }
  return d[a.length][b.length];
}

// How well one typed word matches one name word (0 to 1)
function wordScore(q, w) {
  if (q === w) return 1;
  if (w.startsWith(q)) return 0.9;
  const allowed = q.length >= 8 ? 2 : q.length >= 4 ? 1 : 0;
  const n = distance(q, w);
  return n <= allowed ? 0.8 - 0.1 * n : 0;
}

function nameScore(query, name) {
  const { words: q, legal } = parse(query), { words: w, legal: form } = parse(name);
  // Only "pvt ltd" typed: list every company of that form
  if (!q.length) return legal && ` ${form} `.includes(` ${legal} `) ? (legal === form ? 0.52 : 0.5) : 0;
  // Same legal form as typed ranks first; a different one is still shown
  const bonus = legal && legal === form ? 0.02 : 0;
  if (q.join('') === w.join('')) return 1 + bonus;   // "blue peak" = "Bluepeak"
  let total = 0;
  for (const part of q) {
    const best = Math.max(...w.map(x => wordScore(part, x)));
    // The last word may be a half-typed "private", "pvt", "limited" or "ltd"
    if (!best && part === q.at(-1) && q.length > 1 &&
        Object.keys(LEGAL).some(k => k.startsWith(part))) { total += 1; continue; }
    if (!best) return 0;                             // every typed word must match
    total += best;
  }
  return 0.95 * total / q.length - 0.001 * Math.max(0, w.length - q.length) + bonus;
}

// Where the typed text sits: start > last word > later word > middle > last letter
function placeScore(q, words) {
  const name = words.join(' '), last = words.at(-1) || '';
  if (name === q) return 100;
  if (name.startsWith(q) || name.replace(/ /g, '').startsWith(q.replace(/ /g, ''))) return 90;
  if (last.startsWith(q)) return 80;
  if (words.some(w => w.startsWith(q))) return 75;
  if (last.includes(q)) return name.indexOf(q) === name.length - q.length ? 50 : 65;
  return name.includes(q) ? 60 : 0;
}

function textScore(query, name) {
  const typed = parse(query), real = parse(name);
  const place = typed.words.length ? placeScore(typed.words.join(' '), real.words) : 0;
  if (place) return place + (typed.legal && typed.legal === real.legal ? 2 : 0);
  return nameScore(query, name) * 40;               // small spelling mistakes
}

function numberScore(query, number) {
  const q = query.replace(/[^a-z0-9]/gi, '').toUpperCase();
  if (!/\d/.test(q)) return 0;
  if (number.startsWith(q)) return 95;
  if (number.includes(q)) return number.endsWith(q) ? 55 : 70;
  return q.length === number.length && distance(q, number) <= 2 ? 45 : 0;
}

// Forgiving match: bigger mistakes, or the same letters in another order
const sorted = s => [...s].sort().join('');
function loose(q, w) {
  return wordScore(q, w) > 0 || (q.length >= 5 && distance(q, w) <= 2) ||
    (q.length >= 3 && q[0] === w[0] && sorted(q) === sorted(w));
}

// How far a name is from what was typed (0 = same, 1 = nothing alike)
function gap(q, words) {
  return q.reduce((sum, part) => sum + Math.min(1, ...words.map(w => distance(part, w) / part.length)), 0) / q.length;
}

// Returns { kind: 'all' | 'match' | 'close' | 'suggest' | 'none', results }
function search(companies, query, { state = '', status = '' } = {}) {
  const pool = companies.filter(c => (!state || c.state === state) && (!status || c.status === status));
  const rank = list => list.sort((a, b) => b.score - a.score ||
    STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status) ||
    b.incorporated.localeCompare(a.incorporated));
  if (!/[\p{L}\p{N}]/u.test(query)) return { kind: 'all', results: rank(pool.map(c => ({ ...c, score: 0 }))) };

  const found = score => rank(pool.map(c => {
    const byName = score(c.name), byOld = c.old_name ? score(c.old_name) - 1 : 0;
    const byNumber = numberScore(query, c.company_number);
    const best = Math.max(byName, byOld, byNumber);
    return { ...c, score: best, viaOld: best > 0 && best === byOld };
  }).filter(c => c.score > 0));

  let results = found(n => textScore(query, n));
  if (results.length) return { kind: 'match', results };

  const q = parse(query).words;
  if (!q.length) return { kind: 'none', results };
  results = found(n => { const w = parse(n).words; return q.every(p => w.some(x => loose(p, x))) ? 30 : 0; });
  if (results.length) return { kind: 'close', results };

  results = rank(pool.map(c => ({ ...c, score: 1 - gap(q, parse(c.name).words) }))
    .filter(c => c.score >= 0.55)).slice(0, 5);
  return { kind: results.length ? 'suggest' : 'none', results };
}

if (typeof module !== 'undefined') module.exports = { search };
