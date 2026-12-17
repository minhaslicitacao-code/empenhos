// Coletor Livewire - portal proprio de Porto Velho (Laravel + Livewire/PowerGrid)
// Fluxo: GET /despesas -> snapshot wire do componente despesa-table + cookies + csrf
//        POST /livewire/update -> filtra por favorecido_documento (CNPJ formatado) e pagina
//        GET api/v1/despesas/empenhos/{uuid} -> detalhe JSON completo (doc sem mascara)
const TIMEOUT = 20000;
const UA = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0 Safari/537.36' };
const API = 'https://api.portovelho.ro.gov.br/api/v1';

async function getText(url, opts = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), TIMEOUT);
  try {
    const r = await fetch(url, { ...opts, headers: { ...UA, ...(opts.headers || {}) }, signal: ctrl.signal });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return { html: await r.text(), headers: r.headers };
  } finally { clearTimeout(t); }
}

function fmtCnpj(d) {
  return d.length === 14 ? d.replace(/(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})/, '$1.$2.$3/$4-$5') : d;
}

// Inicia sessao: pagina /despesas -> cookies, csrf, snapshot do despesa-table
async function init(base) {
  const r = await fetch(base + '/despesas', { headers: UA, signal: AbortSignal.timeout(TIMEOUT) });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const html = await r.text();
  const cookies = (r.headers.getSetCookie ? r.headers.getSetCookie() : []).map(c => c.split(';')[0]).join('; ');
  const csrf = (html.match(/data-csrf="([^"]+)"/) || [])[1];
  const snaps = [...html.matchAll(/wire:snapshot="([^"]+)"/g)].map(m => m[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&'));
  const found = snaps.map(s => { try { return JSON.parse(s); } catch (_) { return null; } })
    .map((j, i) => [j, snaps[i]])
    .find(([j]) => j && j.memo && /despesa.?table/i.test(j.memo.name || ''));
  if (!found || !csrf) throw new Error('snapshot despesa-table nao encontrado');
  // anos disponiveis no filtro + portais internos (executivo, camara, ...)
  let anos = [], portais = [12535];
  try { anos = Object.keys(found[0].data.filtros[0].anos[0]).map(Number).filter(Boolean).sort((a, b) => b - a); } catch (_) {}
  try { portais = found[0].data.filtros[0].portais[1].keys.map(Number).filter(Boolean); } catch (_) {}
  return { base, cookies, csrf, snapshot: found[1], anos, portais };
}

// POST /livewire/update com updates (sem calls)
async function upd(sess, updates) {
  const body = JSON.stringify({ components: [{ snapshot: sess.snapshot, updates, calls: [] }] });
  const r = await fetch(sess.base + '/livewire/update', {
    method: 'POST',
    headers: { ...UA, 'Content-Type': 'application/json', 'X-CSRF-TOKEN': sess.csrf, 'X-Livewire': 'true', Cookie: sess.cookies, Referer: sess.base + '/despesas' },
    body, signal: AbortSignal.timeout(TIMEOUT),
  });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const j = await r.json();
  const comp = j.components && j.components[0];
  return (comp && comp.effects && comp.effects.html) || '';
}

// Extrai total de registros + uuids dos links de detalhe da tabela
function parseHtml(html) {
  const txt = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  const total = +((txt.match(/de\s+(\d+)\s+Registros/i) || [])[1] || 0);
  const uuids = [...new Set([...html.matchAll(/despesas\/despesas\/([0-9a-f-]{36})/gi)].map(m => m[1]))];
  return { total, uuids };
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function detalhe(uuid) {
  for (let tent = 0; tent < 3; tent++) {
    try {
      const r = await fetch(`${API}/despesas/empenhos/${uuid}`, { headers: { ...UA, Accept: 'application/json' }, signal: AbortSignal.timeout(TIMEOUT) });
      if (r.status === 429 || r.status >= 500) { await sleep(1000 * (tent + 1)); continue; }
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const j = await r.json();
      return j.data;
    } catch (e) {
      if (tent === 2) throw e;
      await sleep(800 * (tent + 1));
    }
  }
}

function hashEntidade(nome) {
  let h = 0;
  for (const c of String(nome || '')) h = (h * 31 + c.charCodeAt(0)) | 0;
  return Math.abs(h % 100000) || 1;
}

const val = v => (v && typeof v === 'object' ? +v.value : +v) || 0;

function mapear(d, portal, cnpjNum) {
  const ent = (d.unidade_gestora && d.unidade_gestora.nome) || (d.natureza_orcamentaria && d.natureza_orcamentaria.unidade_orcamentaria) || 'PREFEITURA';
  const lic = d.licitacao || {};
  return {
    municipio: portal.municipio,
    base: portal.base,
    entidadeId: hashEntidade(ent),
    entidade: ent,
    empenho: parseInt(d.numero, 10) || 0,
    exercicio: +d.ano || null,
    data: d.data_documento || null,
    fornecedor: (d.favorecido && d.favorecido.nome || '').trim(),
    cnpj: (d.favorecido && d.favorecido.documento || '').replace(/\D/g, '') || cnpjNum,
    historico: d.historico || '',
    especie: (d.empenho && d.empenho.tipo) || d.tipo || '',
    modalidade: [lic.modalidade, lic.numero].filter(x => x && x !== 'Não Aplicável').join(' '),
    noProcesso: (d.processo && String(d.processo.numero || '').trim()) || '',
    elemento: (d.natureza_orcamentaria && d.natureza_orcamentaria.plano_conta_elemento) || '',
    valor: val(d.valor),
    anulado: 0,
    liquidado: val(d.valor_liquidado),
    retido: 0,
    pago: val(d.valor_pago),
    aPagar: val(d.valor_liquidado) - val(d.valor_pago),
    itens: [],
    docUrl: d.id ? `${portal.base}/despesas/despesas/${d.id}` : null,
    syncedAt: new Date().toISOString(),
  };
}

// Detecta portal Livewire/PowerGrid (Porto Velho e similares)
async function probe(base) {
  try {
    const sess = await init(base);
    return { anos: sess.anos };
  } catch (_) { return null; }
}

// Sincroniza um CNPJ: por ano, filtra documento e pagina uuids -> detalhe via API
async function syncCnpj(cnpjNum, portal, anos, onLog, comDetalhe = true, opts = {}) {
  const cfg = portal.cfg || portal.extras || {};
  const anoCorrente = opts.anoCorrente || new Date().getFullYear();
  const sess = await init(portal.base);
  const anosUse = (anos && anos.length ? anos : null) || (cfg.anos && cfg.anos.length ? cfg.anos : sess.anos);
  const doc = fmtCnpj(cnpjNum);
  const achados = [];
  for (const portalId of cfg.portais || sess.portais) {
    for (const ano of anosUse) {
      const updates = { filtro_ano: ano, filtro_portal: portalId, 'filters.input_text.favorecido_documento': doc };
      let { total, uuids } = parseHtml(await upd(sess, updates));
      const seen = new Set(uuids);
      for (let p = 2; p * 10 - 10 < total; p++) {
        const r = parseHtml(await upd(sess, { ...updates, 'paginators.page': p }));
        for (const u of r.uuids) if (!seen.has(u)) { seen.add(u); uuids.push(u); }
      }
      let falhas = 0;
      for (const uuid of uuids) {
        let a;
        if (comDetalhe) {
          let dd;
          try { dd = await detalhe(uuid); } catch (_) { falhas++; continue; }
          if (dd.documento && dd.documento !== 'Original') continue; // ignora Anulacao/Reforco
          a = mapear(dd, portal, cnpjNum);
          if (a.cnpj !== cnpjNum) continue;
          if (opts.somentePendentes && a.exercicio < anoCorrente &&
              isFinite(a.valor) && a.pago >= a.valor - a.anulado - 0.005) continue;
        } else {
          a = { municipio: portal.municipio, base: portal.base, exercicio: ano, uuid, cnpj: cnpjNum };
        }
        achados.push(a);
        await sleep(60);
      }
      if (falhas) onLog && onLog(`${portal.municipio} ${ano} portal ${portalId}: ${falhas} detalhe(s) falharam`);
      if (uuids.length) onLog && onLog(`${portal.municipio} ${ano} portal ${portalId}: ${uuids.length} empenho(s)`);
    }
  }
  return achados;
}

module.exports = { probe, syncCnpj, init, upd, detalhe };
