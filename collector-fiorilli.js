// Coletor Fiorilli - portais da transparencia de Rondonia
// Sistema: Laravel + Inertia (paginas embutem props JSON no atributo data-page)
// API publica: /api/despesas/empenho/{ano}/{pkemp}
const TIMEOUT = 15000;
const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0 Safari/537.36',
  'Accept': 'text/html,application/json',
};

const PODERES = ['EXECUTIVO', 'LEGISLATIVO', 'AUTARQUIA'];
const MENU = 8; // id de menu usado nas rotas /novo/{poder}/.../{menu} (aceito genericamente)

async function getText(url) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), TIMEOUT);
  try {
    const r = await fetch(url, { signal: ctrl.signal, headers: HEADERS });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return await r.text();
  } finally { clearTimeout(t); }
}

async function getJson(url) {
  const r = await getText(url);
  return JSON.parse(r);
}

const htmlDecode = s => s
  .replace(/&quot;/g, '"').replace(/&#039;/g, "'")
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

// Pagina Inertia -> objeto "props" (ou pagina inteira)
async function page(base, path) {
  const html = await getText(`${base}${path}`);
  const m = html.match(/data-page="([^"]+)"/);
  if (!m) throw new Error('sem data-page (nao e Inertia)');
  return JSON.parse(htmlDecode(m[1]));
}

const soDigitos = s => (s || '').replace(/\D/g, '');
const numBR = s => {
  if (s == null || s === '') return 0;
  if (typeof s === 'number') return s;
  return +String(s).replace(/\./g, '').replace(',', '.') || 0;
};
const dataBR = s => {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(s || '');
  return m ? `${m[3]}-${m[2]}-${m[1]}` : null;
};

// Detecta se o portal e Fiorilli. Retorna {exercicios, poderes} ou null.
async function probe(base) {
  for (const p of ['/', '/novo']) {
    let html;
    try { html = await getText(base + p); } catch (_) { continue; }
    if (!/data-page|fiorilli/i.test(html)) continue;
    const m = html.match(/data-page="([^"]+)"/);
    let exercicios = [], poderes = PODERES.slice();
    if (m) {
      try {
        const j = JSON.parse(htmlDecode(m[1]));
        exercicios = (j.props.exercicios || []).map(x => +x.ANO).filter(Boolean).sort((a, b) => b - a);
        if (Array.isArray(j.props.poderes) && j.props.poderes.length)
          poderes = j.props.poderes.map(p => p.value).filter(Boolean);
      } catch (_) {}
    }
    return { exercicios, poderes };
  }
  return null;
}

// Lista todos os fornecedores de um exercicio (paginas de 500)
async function fornecedores(base, ano) {
  const out = [];
  for (let pg = 1; ; pg++) {
    const j = await page(base, `/novo/EXECUTIVO/fornecedor/lista-fornecedores/${ano}/${MENU}?perPage=500&page=${pg}`);
    const f = j.props.fornecedores;
    const data = (f && f.data) || [];
    out.push(...data);
    if (!f || pg >= (f.last_page || 1)) break;
  }
  return out;
}

// Acha o(s) CODIF do CNPJ - tenta ano a ano (do mais recente)
async function encontrarCodif(base, cnpjNum, anos) {
  const lista = (anos && anos.length ? anos : [new Date().getFullYear()]).slice().sort((a, b) => b - a);
  for (const ano of lista) {
    let fs;
    try { fs = await fornecedores(base, ano); } catch (_) { continue; }
    const hit = fs.find(x => soDigitos(x.INSMF) === cnpjNum);
    if (hit) return hit.CODIF;
  }
  return null;
}

// Empenhos do fornecedor num exercicio (todos os poderes, dedup por PKEMP)
async function empenhosFornecedor(base, codif, ano, poderes) {
  const visto = new Map();
  for (const poder of (poderes && poderes.length ? poderes : PODERES)) {
    try {
      const j = await page(base, `/novo/${poder}/fornecedor/detalhes/${codif}/${ano}/${MENU}`);
      const fo = j.props.fornecedor;
      const emp = (Array.isArray(fo) ? fo[0] : fo);
      for (const e of (emp && emp.empenhos) || []) if (!visto.has(e.PKEMP)) { e._poder = poder; visto.set(e.PKEMP, e); }
    } catch (_) {}
  }
  return [...visto.values()];
}

// Detalhe completo do empenho (inclui itens, liquidacoes, pagamentos)
async function detalheEmpenho(base, ano, pkemp) {
  const d = await getJson(`${base}/api/despesas/empenho/${ano}/${pkemp}`);
  return (d.empenho || [])[0] || {};
}

function mapear(e, det, ano, portal, cnpjNum) {
  const liq = numBR(e.LIQUIDADO);
  const pago = numBR(e.PAGO);
  return {
    municipio: portal.municipio,
    base: portal.base,
    entidadeId: +(e.CD_EMPRESA || det.EMPRESA || 0) || null,
    entidade: e.EMPRESA_NOME || 'Executivo',
    empenho: +e.NEMPG,
    exercicio: ano,
    data: dataBR(det.DTEMPENHO || e.DTEMPENHO),
    fornecedor: det.NOME || e.NOME || '',
    cnpj: soDigitos(det.INSMF || e.INSMF || cnpjNum),
    historico: det.OBJETO || e.OBJETO || '',
    especie: e.TPEM || det.TPEM || '',
    modalidade: [det.LICIT, det.NUMLICMOD].filter(Boolean).join(' '),
    noProcesso: det.PROC || e.PROC || '',
    elemento: det.CATEC || '',
    valor: numBR(det.VADEM || e.EMPENHADO),
    anulado: 0,
    liquidado: liq,
    retido: 0,
    pago,
    aPagar: Math.max(0, liq - pago),
    itens: (det.itens || []).map(i => ({
      esp: (i.DESCR || '').replace(/\s+/g, ' ').trim(),
      q: numBR(i.QTD), un: i.UND, vu: numBR(i.VLUNIT), vt: numBR(i.VLTOTAL),
    })),
    docUrl: (e.PKEMP || det.PKEMP)
      ? `${portal.base}/novo/${e._poder || 'EXECUTIVO'}/despesas/empenho/${ano}/${e.PKEMP || det.PKEMP}/${MENU}` : null,
    syncedAt: new Date().toISOString(),
  };
}

// Empenho quitado: pago cobre o valor empenhado (fiorilli nao expoe anulado na lista)
const ehQuitado = (v, p) => { const vi = numBR(v), pi = numBR(p); return isFinite(vi) && isFinite(pi) && pi >= vi - 0.005; };

// Empenhos de um CNPJ num portal Fiorilli num exercicio (codif conhecido)
async function syncAno(cnpjNum, portal, codif, ano, comItens = true, opts = {}) {
  const lista = await empenhosFornecedor(portal.base, codif, ano, portal.poderes || PODERES);
  const antigo = opts.somentePendentes && ano < (opts.anoCorrente || new Date().getFullYear());
  const achados = [];
  for (const e of lista) {
    if (antigo && ehQuitado(e.EMPENHADO, e.PAGO)) continue;
    let det = {};
    if (comItens) { try { det = await detalheEmpenho(portal.base, ano, e.PKEMP); } catch (_) {} }
    achados.push(mapear(e, det, ano, portal, cnpjNum));
  }
  return achados;
}

// Sincroniza um CNPJ num portal Fiorilli. anos = lista ou null (usa 4 mais recentes)
async function syncCnpj(cnpjNum, portal, anos, onLog, comItens = true, opts = {}) {
  const achados = [];
  let anosUse = anos;
  if (!anosUse || !anosUse.length) anosUse = (portal.exercicios || []).slice(0, 4);
  if (!anosUse.length) anosUse = [new Date().getFullYear(), new Date().getFullYear() - 1];

  const codif = await encontrarCodif(portal.base, cnpjNum, anosUse);
  if (!codif) { onLog && onLog(`${portal.municipio}: fornecedor nao cadastrado`); return achados; }

  for (const ano of anosUse) {
    try {
      const l = await syncAno(cnpjNum, portal, codif, ano, comItens, opts);
      if (l.length) onLog && onLog(`${portal.municipio} · ${ano}: ${l.length} empenho(s)`);
      achados.push(...l);
    } catch (e) { onLog && onLog(`${portal.municipio}/${ano}: erro ${e.message}`); }
  }
  return achados;
}

module.exports = { probe, syncCnpj, syncAno, fornecedores, encontrarCodif, empenhosFornecedor, detalheEmpenho, page };
