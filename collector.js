// Coletor - portais da transparencia de Rondonia
// Sistemas suportados: 'elotech' (portaltransparencia-api) e 'fiorilli' (Laravel+Inertia /novo/)
const municipios = require('./municipios');
const fiorilli = require('./collector-fiorilli');
const betha = require('./collector-betha');
const livewire = require('./collector-livewire');

const API = '/portaltransparencia-api';
const TIMEOUT = 12000;
const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0 Safari/537.36',
  'Accept': 'application/json',
};

async function get(url) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), TIMEOUT);
  try {
    const r = await fetch(url, { signal: ctrl.signal, headers: HEADERS });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return await r.json();
  } finally { clearTimeout(t); }
}

// Detecta o sistema de um portal numa base URL.
// Retorna {system:'elotech',entidades} | {system:'fiorilli',exercicios,poderes} | null
async function detectarSistema(base) {
  try {
    const ents = await get(`${base}${API}/api/entidades/lista?fields=id,nome,cnpj`);
    if (Array.isArray(ents) && ents.length)
      return { system: 'elotech', entidades: ents.map(e => ({ id: e.id, nome: e.nome })) };
  } catch (_) {}
  const f = await fiorilli.probe(base);
  if (f) return { system: 'fiorilli', entidades: (f.poderes || []).map(p => ({ id: p, nome: p })), exercicios: f.exercicios, poderes: f.poderes };
  const b = await betha.probe(base);
  if (b) return { system: 'betha', entidades: [{ id: 0, nome: 'Todos' }], cfg: b };
  const l = await livewire.probe(base);
  if (l) return { system: 'livewire', entidades: [{ id: 0, nome: 'Todos' }], cfg: l };
  return null;
}

// Descobre quais municipios tem portal (Elotech ou Fiorilli)
async function descobrirPortais(onProgress) {
  const portais = [];
  const jobs = [];
  for (const [nome, slugs] of municipios) {
    jobs.push(async () => {
      for (const slug of slugs) {
        for (const base of [`https://transparencia.${slug}.ro.gov.br`, `https://portaltransparencia.${slug}.ro.gov.br`, `https://${slug}.oxy.elotech.com.br`]) {
          const det = await detectarSistema(base);
          if (det) {
            portais.push({ municipio: nome, base, ...det, ok: true });
            onProgress && onProgress(nome, base, det.entidades.length, det.system);
            return;
          }
        }
      }
      onProgress && onProgress(nome, null, 0, null);
    });
  }
  // ~8 probes em paralelo
  const workers = Array.from({ length: 8 }, async () => { while (jobs.length) await jobs.shift()(); });
  await Promise.all(workers);
  return portais;
}

// Empenhos de um CNPJ num portal/entidade/ano
async function empenhosCnpj(base, entidade, ano, cnpjNum) {
  const search = encodeURIComponent(`id.exercicio=='${ano}' and id.entidade=='${entidade}' and fornecedor.cnpj==${cnpjNum}`);
  const d = await get(`${base}${API}/empenhos/lista?search=${search}&entidade=${entidade}&size=500&sort=data,DESC`);
  return d.content || [];
}

async function detalhe(base, entidade, ano, empenho) {
  return get(`${base}${API}/empenhos/detalhe?search=id.entidade%3D%3D${entidade}&entidade=${entidade}&exercicio=${ano}&empenho=${empenho}`);
}

async function itens(base, entidade, ano, empenho) {
  const d = await get(`${base}${API}/empenhos/detalhe/itens?search=id.entidade%3D%3D${entidade}&entidade=${entidade}&exercicio=${ano}&empenho=${empenho}`);
  return (d.content || d || []);
}

async function exercicios(base, entidade) {
  try {
    const d = await get(`${base}${API}/api/exercicios/entidade/${entidade}`);
    return (Array.isArray(d) ? d : []).map(x => x.exercicio || x.id || x).filter(y => +y >= 2013).sort((a, b) => b - a);
  } catch (_) { return [new Date().getFullYear(), new Date().getFullYear() - 1]; }
}

// Empenho totalmente quitado (pago >= valor - anulado). Campos podem ser null.
const ehQuitado = (valor, anulado, pago) => {
  const v = +(valor ?? NaN), a = +(anulado ?? 0), p = +(pago ?? NaN);
  return isFinite(v) && isFinite(p) && p >= v - a - 0.005;
};

// Regra de anos anteriores: se somentePendentes, mantem so o que nao foi pago/entregue
// somentePendentes = false => traz tudo (busca explicita de periodo)
const filtraPendente = (a, anoCorrente, somentePendentes) =>
  !somentePendentes || !a.exercicio || a.exercicio >= anoCorrente ||
  !ehQuitado(a.valor, a.anulado, a.pago);

// Sincroniza um CNPJ em todos os portais/entidades/anos
// onLog(msg) para acompanhar. opts.somentePendentes filtra anos anteriores ao corrente.
async function syncCnpj(cnpjNum, portais, anos, onLog, comItens = true, opts = {}) {
  const anoCorrente = new Date().getFullYear();
  const sp = !!opts.somentePendentes;
  const achados = [];
  for (const portal of portais) {
    if (portal.system === 'fiorilli') {
      const l = await fiorilli.syncCnpj(cnpjNum, portal, anos, onLog, comItens, { somentePendentes: sp, anoCorrente });
      achados.push(...l);
      continue;
    }
    if (portal.system === 'betha') {
      const l = await betha.syncCnpj(cnpjNum, portal, anos, onLog, comItens, { somentePendentes: sp, anoCorrente });
      achados.push(...l);
      continue;
    }
    if (portal.system === 'livewire') {
      const l = await livewire.syncCnpj(cnpjNum, portal, anos, onLog, comItens, { somentePendentes: sp, anoCorrente });
      achados.push(...l);
      continue;
    }
    for (const ent of portal.entidades) {
      let anosUse = anos;
      if (!anosUse) {
        anosUse = await exercicios(portal.base, ent.id).catch(() => []);
        anosUse = anosUse.slice(0, 4); // 4 exercicios mais recentes
      }
      for (const ano of anosUse) {
        let lista;
        try { lista = await empenhosCnpj(portal.base, ent.id, ano, cnpjNum); }
        catch (e) { onLog && onLog(`${portal.municipio}/${ent.id}/${ano}: erro ${e.message}`); continue; }
        if (!lista.length) continue;
        onLog && onLog(`${portal.municipio} · ${ent.nome} · ${ano}: ${lista.length} empenho(s)`);
        const anoAntigo = sp && ano < anoCorrente;
        for (const e of lista) {
          // pre-filtro: quitado em ano anterior nao vale request de detalhe
          if (anoAntigo && ehQuitado(e.valorEmpenhado, e.valorAnulado, e.valorPago)) continue;
          let det = {}, its = [];
          try { det = await detalhe(portal.base, ent.id, ano, e.empenho); } catch (_) {}
          if (comItens) { try { its = await itens(portal.base, ent.id, ano, e.empenho); } catch (_) {} }
          const rec = {
            municipio: portal.municipio,
            base: portal.base,
            entidadeId: ent.id,
            entidade: ent.nome,
            empenho: e.empenho,
            exercicio: ano,
            data: det.data || e.data,
            fornecedor: det.nome || (e.nome || '').replace(/^[\d.\/*-]+ - /, ''),
            cnpj: (det.cnpj || cnpjNum || '').replace(/\D/g, ''),
            historico: det.historico || e.historico || '',
            especie: det.especie || '',
            modalidade: det.modalidade || '',
            noProcesso: det.noProcesso || '',
            elemento: det.descricaoElemento || '',
            valor: +(det.valor ?? e.valorEmpenhado ?? 0),
            anulado: +(det.valorAnulado ?? e.valorAnulado ?? 0),
            liquidado: +(det.valorLiquidado ?? e.valorLiquidado ?? 0),
            retido: +(det.valorRetido ?? e.valorRetido ?? 0),
            pago: +(det.valorPago ?? e.valorPago ?? 0),
            aPagar: +(det.valorAPagar ?? e.valorAPagar ?? 0),
            itens: its.map(i => ({ esp: (i.especificacao || '').replace(/\s+/g, ' ').trim(), q: i.quantidade, un: i.unidade, vu: i.valorUnitario, vt: i.valorTotal })),
            docUrl: `${portal.base}${API}/empenhos/nota-empenho?entidade=${ent.id}&exercicio=${ano}&empenho=${e.empenho}&unidadeOrcamentaria=0101${det.id ? '&id=' + det.id : ''}`,
            syncedAt: new Date().toISOString(),
          };
          if (filtraPendente(rec, anoCorrente, sp)) achados.push(rec);
        }
      }
    }
  }
  return achados;
}

module.exports = { descobrirPortais, detectarSistema, syncCnpj, exercicios, empenhosCnpj, detalhe, itens, get };
