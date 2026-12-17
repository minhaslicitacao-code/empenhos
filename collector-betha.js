// Coletor Betha - portais WordPress que embutem transparencia.betha.cloud
// Fluxo: token anonimo OAuth -> App-Context (base64 {portal}) -> busca-textual + detalhes
const TIMEOUT = 15000;
const UA = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0 Safari/537.36' };

const OAUTH = 'https://plataforma-oauth.betha.cloud/auth/oauth2/authorize' +
  '?response_type=token&client_id=91a97459-f1d8-4b29-b5fa-2e51d1692623' +
  '&redirect_uri=' + encodeURIComponent('https://transparencia.betha.cloud/auth-callback.html') +
  '&scope=transparencia.public&bth_ignore_origin=true&access_mode=anonymous';
const API = 'https://api.transparencia.betha.cloud/transparencia';
const PAGINAS_DESPESAS = [
  '/dados/despesas_empenhadas_liquidadas_pagas',      // portais WordPress (ATHUS)
  '/dados/despesas_empenhadas',                     // santaluzia e similares
  '/dados/despesas_por_credor',
  '/pagina/despesas-empenhadas-liquidadas-e-pagas', // portais Laravel custom
  '/',
];

let _token = { tok: null, exp: 0 };
async function token() {
  if (_token.tok && Date.now() < _token.exp) return _token.tok;
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), TIMEOUT);
  try {
    const r = await fetch(OAUTH, { headers: UA, redirect: 'manual', signal: ctrl.signal });
    const loc = r.headers.get('location') || '';
    const tok = (loc.match(/access_token=([^&]+)/) || [])[1];
    if (!tok) throw new Error('sem access_token (HTTP ' + r.status + ')');
    _token = { tok, exp: Date.now() + 30 * 60 * 1000 };
    return tok;
  } finally { clearTimeout(t); }
}

async function req(url, opts = {}, retry = true) {
  const tok = await token();
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), TIMEOUT);
  try {
    const r = await fetch(url, {
      ...opts,
      signal: ctrl.signal,
      headers: { ...UA, 'Accept': 'application/json', 'Authorization': 'Bearer ' + tok, ...(opts.headers || {}) },
    });
    if (r.status === 401 && retry) { _token = { tok: null, exp: 0 }; return req(url, opts, false); }
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return await r.json();
  } finally { clearTimeout(t); }
}

const appCtx = portal => Buffer.from(JSON.stringify({ portal })).toString('base64');

// Extrai {portal, consulta} das paginas de despesas do portal
async function extrairConfig(base) {
  for (const path of PAGINAS_DESPESAS) {
    let h;
    try {
      const r = await fetch(base + path, { headers: UA, signal: AbortSignal.timeout(TIMEOUT) });
      if (!r.ok) continue;
      h = await r.text();
    } catch (_) { continue; }
    if (!/betha\.cloud/i.test(h)) continue;
    // iframe direto: betha.cloud/#/{portal}/consulta/{id} ou /incorporacao/{b64}
    let m = h.match(/transparencia\.betha\.cloud\/#\/([^/]+)\/consulta\/(\d+)/);
    if (m) {
      const mc = h.match(/despesas_por_credor[\s\S]{0,400}?consulta\/(\d+)/);
      return { portal: m[1], consulta: +m[2], consultaCredor: mc ? +mc[1] : null };
    }
    m = h.match(/transparencia\.betha\.cloud\/#\/([^/]+)\/incorporacao\/([A-Za-z0-9+/=_-]+)/);
    if (m) {
      const inc = await req(`${API}/api/incorporacao/${Buffer.from(m[2], 'base64').toString()}`, { headers: { 'App-Context': appCtx(m[1]) } });
      if (inc.consulta && inc.consulta.id) return { portal: m[1], consulta: inc.consulta.id };
    }
    // portal WordPress: BETHA_BASE(_URL) + case "despesas_empenhadas..." -> load("consulta/N"|"incorporacao/B64")
    const portal = ((h.match(/BETHA_BASE(?:_URL)?\s*=\s*["']([^"']+)/) || [])[1] || '').match(/#\/([^/]+)\//);
    if (!portal) continue;
    const mm = h.match(/despesas_empenhadas_liquidadas_pagas[\s\S]{0,400}?(?:consulta\/(\d+)|incorporacao\/([A-Za-z0-9+/=]+))/);
    let consulta = mm && (mm[1] ? +mm[1] : null);
    if (!consulta && mm && mm[2]) {
      const inc = await req(`${API}/api/incorporacao/${Buffer.from(mm[2], 'base64').toString()}`, { headers: { 'App-Context': appCtx(portal[1]) } });
      consulta = inc.consulta && inc.consulta.id;
    }
    if (!consulta) {
      const g = h.match(/consulta\/(\d+)/);
      if (g) consulta = +g[1];
    }
    // consulta "despesas por credor": traz liquidado/pago reais por empenho
    const mc = h.match(/despesas_por_credor[\s\S]{0,400}?(?:consulta\/(\d+)|incorporacao\/([A-Za-z0-9+/=]+))/);
    let consultaCredor = mc && mc[1] ? +mc[1] : null;
    if (!consultaCredor && mc && mc[2]) {
      try {
        const inc = await req(`${API}/api/incorporacao/${Buffer.from(mc[2], 'base64').toString()}`, { headers: { 'App-Context': appCtx(portal[1]) } });
        consultaCredor = inc.consulta && inc.consulta.id || null;
      } catch (_) {}
    }
    if (consulta) return { portal: portal[1], consulta, consultaCredor };
  }
  return null;
}

// Detecta portal Betha numa base URL (retorna config ou null)
async function probe(base) {
  try { return await extrairConfig(base); } catch (_) { return null; }
}

function hashEntidade(nome) {
  let h = 0;
  for (const c of String(nome || '')) h = (h * 31 + c.charCodeAt(0)) | 0;
  return Math.abs(h % 100000) || 1;
}

// Busca paginada por CNPJ (somente digitos)
async function buscar(base, cfg, cnpjNum, offset = 0, limit = 500) {
  return req(`${API}/api/busca-textual/${cfg.consulta}?offset=${offset}&limit=${limit}`, {
    method: 'POST',
    headers: { 'App-Context': appCtx(cfg.portal), 'Content-Type': 'application/json' },
    body: JSON.stringify({ 'credor.cnpjCpfCredor': [cnpjNum] }),
  });
}

async function detalhe(cfg, id) {
  return req(`${API}/api/busca/${cfg.consulta}/detalhes/${encodeURIComponent(id)}`, {
    headers: { 'App-Context': appCtx(cfg.portal) },
  });
}

function mapear(hit, det, portal, cnpjNum) {
  const sm = hit.sourceAsMap || {};
  const nomeEnt = det.nomeEntidade || 'PREFEITURA';
  const ano = +(det.dataEmpenho || sm.dataEmpenho || '').slice(0, 4) || null;
  return {
    municipio: portal.municipio,
    base: portal.base,
    entidadeId: hashEntidade(nomeEnt),
    entidade: nomeEnt,
    empenho: +(det.numeroEmpenho || sm.numeroEmpenho),
    exercicio: ano,
    data: (det.dataEmpenho || sm.dataEmpenho || null),
    fornecedor: (det.credor && det.credor.nomeCredor || sm.credor && sm.credor.nomeCredor || '').trim(),
    cnpj: cnpjNum,
    historico: det.historicoEmpenho || sm.historicoEmpenho || '',
    especie: det.tipoEmpenho || '',
    modalidade: [(det.licitacao && det.licitacao.tipoLicitacao), (det.licitacao && det.licitacao.numeroLicitacao)].filter(Boolean).join(' '),
    noProcesso: det.numeroProcesso || det.numeroControleProcesso || '',
    elemento: [det.idElemento, det.descricaoElemento].filter(Boolean).join(' - '),
    valor: +(det.valorEmpenho || det.valorEmpenho === 0 ? det.valorEmpenho : sm.valorEmpenho) || 0,
    anulado: 0,
    liquidado: +(det.valorLiquidadoEmpenho ?? sm.valorLiquidadoEmpenho ?? 0),
    retido: 0,
    pago: +(det.valorPagoEmpenho ?? sm.valorPagoEmpenho ?? 0),
    aPagar: (() => {
      const s = det.saldoAPagar ?? sm.saldoAPagar;
      if (s === '' || s == null) { // consulta nao devolve saldo -> estima pelo empenhado-liquidado
        return Math.max(+(det.valorEmpenho || sm.valorEmpenho || 0) - +(det.valorLiquidadoEmpenho ?? sm.valorLiquidadoEmpenho ?? 0), 0);
      }
      return +s;
    })(),
    itens: (Array.isArray(det.itens) ? det.itens : []).map(it => ({
      esp: String(it.descricaoItem || '').trim(),
      q: +it.quantidadeItem || 0,
      un: it.unidadeMedidaItem || '',
      vu: +it.valorUnitarioItem || 0,
      vt: +it.valorTotalItem || 0,
    })),
    docUrl: (() => {
      const c = portal.cfg || portal.extras || portal;
      return c.portal && c.consulta && hit.id
        ? `https://transparencia.betha.cloud/#/${c.portal}/consulta/${c.consulta}/detalhe/${hit.id}` : null;
    })(),
    syncedAt: new Date().toISOString(),
  };
}

// Enriquecimento: consulta "despesas por credor" traz liquidado/pago reais por empenho
async function enriquecerCredor(base, cfg, cnpjNum) {
  if (!cfg.consultaCredor) return null;
  const cfg2 = { portal: cfg.portal, consulta: cfg.consultaCredor };
  const porEnt = new Map();  // "entidade|ano|numero" -> {liq, pago}
  const porNum = new Map();  // "ano|numero" -> {liq, pago} (so quando unico)
  const numCount = new Map();
  let offset = 0;
  for (;;) {
    const j = await buscar(base, cfg2, cnpjNum, offset, 500);
    const hits = j.hits || [];
    if (!hits.length) break;
    for (const hit of hits) {
      const sm = hit.sourceAsMap || {};
      const doc = String(sm.cnpjCpf || '').replace(/\D/g, '');
      const raiz = String(cnpjNum).replace(/\D/g, '').slice(0, 8);
      if (!(doc === String(cnpjNum).replace(/\D/g, '') || (doc.length >= 8 && doc.slice(0, 8) === raiz))) continue;
      let det = {};
      try { det = await detalhe(cfg2, hit.id); } catch (_) { continue; }
      const ent = String(det.nomeEntidade || sm.nomeEntidade || '').toUpperCase();
      for (const e of det.empenhos || []) {
        const v = { liq: +e.valorLiquidado || 0, pago: +e.valorPago || 0, emp: +e.valorEmpenho || 0 };
        porEnt.set(`${ent}|${e.ano}|${e.numero}`, v);
        const k2 = `${e.ano}|${e.numero}`;
        numCount.set(k2, (numCount.get(k2) || 0) + 1);
        if (numCount.get(k2) === 1) porNum.set(k2, v); else porNum.delete(k2);
      }
    }
    offset += hits.length;
    if (offset >= (j.totalHits || 0)) break;
  }
  return porEnt.size ? { porEnt, porNum } : null;
}

// Sincroniza um CNPJ num portal Betha (todos os exercicios de uma vez)
async function syncCnpj(cnpjNum, portal, anos, onLog, comDetalhe = true, opts = {}) {
  const cfg = portal.cfg || portal.extras || portal;
  const anoCorrente = opts.anoCorrente || new Date().getFullYear();
  const achados = [];
  let offset = 0;
  for (;;) {
    const j = await buscar(portal.base, cfg, cnpjNum, offset, 500);
    const hits = j.hits || [];
    if (!hits.length) break;
    for (const hit of hits) {
      const sm = hit.sourceAsMap || {};
      const ano = +(sm.dataEmpenho || '').slice(0, 4) || null;
      if (anos && anos.length && ano && !anos.includes(ano)) continue;
      // pre-filtro: ano anterior quitado nao vale request de detalhe
      if (opts.somentePendentes && ano && ano < anoCorrente &&
          isFinite(+sm.valorEmpenho) && +sm.valorPagoEmpenho >= +sm.valorEmpenho - 0.005) continue;
      let det = {};
      if (comDetalhe) { try { det = await detalhe(cfg, hit.id); } catch (_) {} }
      const a = mapear(hit, det, portal, cnpjNum);
      if (anos && anos.length && a.exercicio && !anos.includes(a.exercicio)) continue;
      achados.push(a);
    }
    offset += hits.length;
    if (offset >= (j.totalHits || 0)) break;
  }
  // enriquece com liquidado/pago reais (consulta por credor)
  try {
    const enr = await enriquecerCredor(portal.base, cfg, cnpjNum);
    if (enr) for (const a of achados) {
      const v = enr.porEnt.get(`${String(a.entidade||'').toUpperCase()}|${a.exercicio}|${a.empenho}`) ||
                enr.porNum.get(`${a.exercicio}|${a.empenho}`);
      if (v) {
        a.liquidado = v.liq; a.pago = v.pago;
        a.aPagar = Math.max((a.valor||0) - (a.anulado||0) - v.pago, 0);
      }
    }
  } catch (_) {}
  if (achados.length) onLog && onLog(`${portal.municipio}: ${achados.length} empenho(s)`);
  return achados;
}

module.exports = { probe, extrairConfig, syncCnpj, buscar, detalhe, enriquecerCredor };
