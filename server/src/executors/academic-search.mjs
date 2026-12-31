import { nowIso } from '../db.mjs';

const DBLP_ENDPOINT = ['https://', 'dblp.org/search/publ/api'].join('');
const ARXIV_ENDPOINT = ['https://', 'export.arxiv.org/api/query'].join('');

export async function searchDblp(query, limit = 10) {
  const url = `${DBLP_ENDPOINT}?q=${encodeURIComponent(query)}&h=${limit}&format=json`;
  const resp = await fetch(url, { signal: AbortSignal.timeout(12000) });
  if (!resp.ok) throw new Error(`DBLP 接口返回 HTTP ${resp.status}`);
  const data = await resp.json();
  const hits = data?.result?.hits?.hit || [];
  return hits.map((h) => {
    const info = h.info || {};
    const rawAuthors = info.authors?.author;
    const authors = Array.isArray(rawAuthors)
      ? rawAuthors.map((a) => (typeof a === 'string' ? a : a.text))
      : rawAuthors
        ? [typeof rawAuthors === 'string' ? rawAuthors : rawAuthors.text]
        : [];
    return {
      source: 'DBLP',
      title: (info.title || '').replace(/\.$/, ''),
      authors,
      year: info.year ? Number(info.year) : null,
      venue: info.venue || '',
      doi: info.doi || '',
      url: info.ee || info.url || '',
      entryKey: info.key || ''
    };
  });
}

export async function searchArxiv(query, limit = 10) {
  const url = `${ARXIV_ENDPOINT}?search_query=all:${encodeURIComponent(query)}&start=0&max_results=${limit}`;
  const resp = await fetch(url, { signal: AbortSignal.timeout(12000) });
  if (!resp.ok) throw new Error(`arXiv 接口返回 HTTP ${resp.status}`);
  const xml = await resp.text();
  const entries = xml.split('<entry>').slice(1);
  return entries.map((chunk) => {
    const getTag = (tag) => {
      const m = chunk.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`));
      return m ? m[1].replace(/\s+/g, ' ').trim() : '';
    };
    const authors = [...chunk.matchAll(/<name>([^<]+)<\/name>/g)].map((m) => m[1].trim());
    const idUrl = getTag('id');
    const published = getTag('published');
    return {
      source: 'arXiv',
      title: getTag('title'),
      authors,
      year: published ? Number(published.slice(0, 4)) : null,
      venue: 'arXiv',
      doi: '',
      url: idUrl,
      abstract: getTag('summary')
    };
  });
}

export function parseBibtex(bibtexText) {
  const entries = [];
  const rawBlocks = bibtexText.split(/@(?=[a-zA-Z]+\s*\{)/).filter((b) => b.trim());
  for (const block of rawBlocks) {
    const header = block.match(/^([a-zA-Z]+)\s*\{\s*([^,\s]+)\s*,/);
    if (!header) continue;
    const fields = {};
    const fieldRegex = /([a-zA-Z0-9_-]+)\s*=\s*(?:\{([\s\S]*?)\}|"([\s\S]*?)"|(\d+))\s*,?/g;
    let m;
    while ((m = fieldRegex.exec(block)) !== null) {
      fields[m[1].toLowerCase()] = (m[2] ?? m[3] ?? m[4] ?? '').replace(/\s+/g, ' ').trim();
    }
    if (!fields.title) continue;
    entries.push({
      source: 'BibTeX导入',
      entryKey: header[2],
      title: fields.title.replace(/[{}]/g, ''),
      authors: fields.author ? fields.author.split(/\s+and\s+/i).map((a) => a.trim()) : [],
      year: fields.year ? Number(fields.year) : null,
      venue: fields.booktitle || fields.journal || '',
      doi: fields.doi || '',
      url: fields.url || (fields.doi ? `https://doi.org/${fields.doi}` : '')
    });
  }
  return entries;
}

export function parseRis(risText) {
  const records = risText.split(/\nER\s*-\s*/);
  const entries = [];
  for (const rec of records) {
    const lines = rec.split(/\r?\n/);
    let title = '';
    const authors = [];
    let year = null;
    let venue = '';
    let doi = '';
    let url = '';
    for (const line of lines) {
      const m = line.match(/^([A-Z0-9]{2})\s*-\s*(.*)$/);
      if (!m) continue;
      const [, tag, val] = m;
      const v = val.trim();
      if (tag === 'TI' || tag === 'T1') title = v;
      else if (tag === 'AU' || tag === 'A1') authors.push(v);
      else if (tag === 'PY' || tag === 'Y1') year = Number(v.slice(0, 4)) || null;
      else if (tag === 'JO' || tag === 'T2') venue = v;
      else if (tag === 'DO') doi = v;
      else if (tag === 'UR') url = v;
    }
    if (title) {
      entries.push({ source: 'RIS导入', title, authors, year, venue, doi, url: url || (doi ? `https://doi.org/${doi}` : '') });
    }
  }
  return entries;
}

export function deduplicatePapers(papers) {
  const seenDoi = new Set();
  const seenTitle = new Set();
  const unique = [];
  let duplicateCount = 0;

  for (const p of papers) {
    const normDoi = (p.doi || '').toLowerCase().trim();
    const normTitle = (p.title || '').toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]/g, '');
    if ((normDoi && seenDoi.has(normDoi)) || (normTitle && seenTitle.has(normTitle))) {
      duplicateCount += 1;
      continue;
    }
    if (normDoi) seenDoi.add(normDoi);
    if (normTitle) seenTitle.add(normTitle);
    unique.push(p);
  }
  return { unique, duplicateCount };
}

export async function runLiteratureSearch({ query, sources = ['dblp', 'arxiv'], bibtexText = '', risText = '', limit = 8 }) {
  const searchedAt = nowIso();
  const rawResults = [];
  const sourceStatus = [];

  for (const src of sources) {
    if (src === 'dblp' && query) {
      try {
        const items = await searchDblp(query, limit);
        rawResults.push(...items);
        sourceStatus.push({ source: 'DBLP', status: 'ok', count: items.length });
      } catch (err) {
        sourceStatus.push({ source: 'DBLP', status: 'failed', error: err.message });
      }
    } else if (src === 'arxiv' && query) {
      try {
        const items = await searchArxiv(query, limit);
        rawResults.push(...items);
        sourceStatus.push({ source: 'arXiv', status: 'ok', count: items.length });
      } catch (err) {
        sourceStatus.push({ source: 'arXiv', status: 'failed', error: err.message });
      }
    }
  }

  if (bibtexText) {
    const parsed = parseBibtex(bibtexText);
    rawResults.push(...parsed);
    sourceStatus.push({ source: 'BibTeX导入', status: 'ok', count: parsed.length });
  }
  if (risText) {
    const parsed = parseRis(risText);
    rawResults.push(...parsed);
    sourceStatus.push({ source: 'RIS导入', status: 'ok', count: parsed.length });
  }

  const { unique, duplicateCount } = deduplicatePapers(rawResults);
  return {
    searchedAt,
    query,
    sourceStatus,
    totalRaw: rawResults.length,
    duplicateRemoved: duplicateCount,
    papers: unique
  };
}
