// Monitor CNPJ - Rondonia
// node server.js  -> http://localhost:3030
const http = require('http');
const fs = require('fs');
const path = require('path');
const { descobrirPortais, syncCnpj } = require('./collector');

const PORT = 3030;
const DB = path.join(__dirname, 'data', 'db.json');

function load() {
  let d = {};
  try { d = JSON.parse(fs.readFileSync(DB, 'utf8')); } catch (_) {}
  return { cnpj: [], portais: [], empenhos: [], log: [], ...d };
}
function save(db) { fs.writeFileSync(DB, JSON.stringify(db)); }

const soNumeros = s => (s || '').replace(/\D/g, '');
const fmtCnpj = s => soNumeros(s).replace(/(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})/, '$1.$2.$3/$4-$5');

let syncing = false;

// Executa o sync de uma lista de CNPJs em todos os portais (em background)
async function executarSync(alvo, anos, completo) {
  const portais = load().portais;
  const d0 = load();
  d0.log = [`Sync iniciado: ${alvo.join(', ')}${anos ? ` (${anos[0]}-${anos[anos.length - 1]})` : ' (últimos 4 exercícios)'}${completo ? ' [histórico completo]' : ''}`];
  save(d0);
  for (const cnpj of alvo) {
    const ach = await syncCnpj(cnpj, portais, anos, msg => {
      const d = load(); d.log.push(msg); save(d);
    }, true, { somentePendentes: !completo });
    const d = load();
    let novos = 0;
    for (const e of ach) {
      const i = d.empenhos.findIndex(x =>
        x.municipio === e.municipio && x.entidadeId === e.entidadeId &&
        x.exercicio === e.exercicio && x.empenho === e.empenho && x.cnpj === e.cnpj);
      if (i >= 0) { e.entregueManual = d.empenhos[i].entregueManual || e.entregueManual; e.anuladoManual = d.empenhos[i].anuladoManual || e.anuladoManual; e.criadoEm = d.empenhos[i].criadoEm; d.empenhos[i] = e; }
      else { e.criadoEm = new Date().toISOString().slice(0, 10); d.empenhos.push(e); novos++; }
    }
    d.log.push(`CNPJ ${fmtCnpj(cnpj)}: ${ach.length} empenho(s) sincronizados${novos ? ' — ' + novos + ' NOVO(S)' : ''}`);
    d.lastSync = new Date().toISOString();
    save(d);
  }
  const d = load(); d.log.push('Sync concluído.'); save(d);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const json = (o, st = 200) => { res.writeHead(st, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
  const db = load();

  const body = () => new Promise(r => { let b = ''; req.on('data', c => b += c); req.on('end', () => r(b ? JSON.parse(b) : {})); });

  try {
    // ------- CNPJs cadastrados -------
    if (url.pathname === '/api/cnpj' && req.method === 'GET') return json(db.cnpj);
    if (url.pathname === '/api/cnpj' && req.method === 'POST') {
      const b = await body();
      const c = soNumeros(b.cnpj);
      if (c.length !== 14) return json({ erro: 'CNPJ inválido' }, 400);
      const ex = db.cnpj.find(x => x.cnpj === c);
      if (ex) { if (b.nome !== undefined) ex.nome = b.nome; }
      else {
        db.cnpj.push({ cnpj: c, cnpjFmt: fmtCnpj(c), nome: b.nome || '', addedAt: new Date().toISOString() });
        // CNPJ novo: ja dispara a busca completa (todos os anos) em background
        if (!syncing && db.portais.length) {
          syncing = true;
          executarSync([c], null, true)
            .catch(e => { const dd = load(); dd.log.push('Erro sync auto: ' + e.message); save(dd); })
            .finally(() => { syncing = false; });
        }
      }
      save(db);
      return json(db.cnpj);
    }
    if (url.pathname.startsWith('/api/cnpj/') && req.method === 'DELETE') {
      const c = soNumeros(url.pathname.split('/').pop());
      db.cnpj = db.cnpj.filter(x => x.cnpj !== c);
      save(db);
      return json(db.cnpj);
    }

    // ------- Portais descobertos -------
    if (url.pathname === '/api/portais' && req.method === 'GET') return json(db.portais);
    if (url.pathname === '/api/descobrir' && req.method === 'POST') {
      db.log = [];
      db.log.push('Descobrindo portais em RO (Elotech + Fiorilli)...');
      save(db);
      descobrirPortais((m, base, n, system) => {
        const d = load(); d.log.push(base ? `${m}: ${base} [${system}] (${n} entidades)` : `${m}: sem portal suportado`); save(d);
      }).then(portais => {
        const d = load(); d.portais = portais;
        const por = {}; portais.forEach(x => por[x.system] = (por[x.system] || 0) + 1);
        d.log.push(`Pronto: ${portais.length} portais ativos (${Object.entries(por).map(([s, n]) => `${n} ${s}`).join(', ')}).`); save(d);
      }).catch(e => { const d = load(); d.log.push('Erro: ' + e.message); save(d); });
      return json({ ok: true });
    }

    // ------- Sync empenhos -------
    if (url.pathname === '/api/sync' && req.method === 'POST') {
      if (syncing) return json({ erro: 'Sync em andamento' }, 409);
      const b = await body();
      const alvo = b.cnpj ? [soNumeros(b.cnpj)] : db.cnpj.map(x => x.cnpj);
      if (!db.portais.length) return json({ erro: 'Rode /api/descobrir antes' }, 400);
      let anos = Array.isArray(b.anos) && b.anos.length ? b.anos.map(Number).filter(Boolean) : null;
      if (!anos && b.anoDe) {
        const de = +b.anoDe, ate = +(b.anoAte || b.anoDe);
        anos = []; for (let a = de; a <= ate; a++) anos.push(a);
      }
      const completo = !!b.completo; // true = traz tudo dos anos pedidos; false = anos anteriores so pendentes
      syncing = true;
      executarSync(alvo, anos, completo)
        .catch(e => { const d = load(); d.log.push('Erro sync: ' + e.message); save(d); })
        .finally(() => { syncing = false; });
      return json({ ok: true });
    }
    if (url.pathname === '/api/log' && req.method === 'GET') return json({ log: db.log.slice(-60), syncing, lastSync: db.lastSync || null });

    // ------- Consulta -------
    // Marcar/desmarcar entrega manual (orgao nao atualizou o portal)
    if (url.pathname === '/api/entregar' && req.method === 'POST') {
      const b = await body(req);
      const e = db.empenhos.find(x =>
        x.municipio === b.municipio && +x.entidadeId === +b.entidadeId &&
        +x.exercicio === +b.exercicio && +x.empenho === +b.empenho && x.cnpj === b.cnpj);
      if (e) { e.entregueManual = !!b.on; e.anuladoManual = !!b.anulado; save(db); }
      return json({ ok: !!e });
    }

    if (url.pathname === '/api/empenhos' && req.method === 'GET') {
      const q = url.searchParams;
      let r = db.empenhos;
      if (q.get('cnpj')) { const c = soNumeros(q.get('cnpj')); r = r.filter(x => x.cnpj === c); }
      if (q.get('empresa')) { const s = q.get('empresa').toLowerCase(); r = r.filter(x => (x.fornecedor || '').toLowerCase().includes(s)); }
      if (q.get('empenho')) r = r.filter(x => String(x.empenho) === q.get('empenho'));
      if (q.get('processo')) r = r.filter(x => String(x.noProcesso).includes(q.get('processo')));
      if (q.get('municipio')) { const s = q.get('municipio').toLowerCase(); r = r.filter(x => x.municipio.toLowerCase().includes(s)); }
      if (q.get('de')) r = r.filter(x => x.data >= q.get('de'));
      if (q.get('ate')) r = r.filter(x => x.data <= q.get('ate'));
      if (q.get('item')) { const s = q.get('item').toLowerCase(); r = r.filter(x => x.itens.some(i => i.esp.toLowerCase().includes(s))); }
      const sit = q.get('situacao');
      const anul = x => !!x.anuladoManual || ((x.valor || 0) > 0 && (x.anulado || 0) >= (x.valor || 0) - 0.005);
      const entregue = x => !anul(x) && ((x.pago || 0) > 0 || (x.liquidado || 0) >= (x.valor || 0) - (x.anulado || 0) - 0.005 || !!x.entregueManual);
      if (sit === 'anulado') r = r.filter(anul);
      if (sit === 'pago') r = r.filter(entregue);
      if (sit === 'pendente') r = r.filter(x => !entregue(x) && !anul(x));
      r = r.slice().sort((a, b) => (b.data || '').localeCompare(a.data || ''));
      const tot = r.reduce((a, e) => ({ v: a.v + e.valor, p: a.p + e.pago }), { v: 0, p: 0 });
      return json({ n: r.length, totais: tot, empenhos: r });
    }

    // ------- Static -------
    const file = url.pathname === '/' ? '/index.html' : url.pathname;
    const fp = path.join(__dirname, 'public', path.normalize(file).replace(/^([/\\])+/, ''));
    if (fp.startsWith(path.join(__dirname, 'public')) && fs.existsSync(fp)) {
      const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css' }[path.extname(fp)] || 'text/plain';
      res.writeHead(200, { 'Content-Type': mime });
      return res.end(fs.readFileSync(fp));
    }
    res.writeHead(404); res.end('404');
  } catch (e) { json({ erro: e.message }, 500); }
});

server.listen(PORT, () => console.log(`http://localhost:${PORT}`));

// ------- Sync automático: na inicialização e a cada SYNC_HORAS (padrao 6h) -------
const SYNC_MS = +(process.env.SYNC_HORAS || 6) * 3600e3;
function autoSync() {
  const d = load();
  if (syncing || !d.cnpj.length || !d.portais.length) return;
  syncing = true;
  executarSync(d.cnpj.map(x => x.cnpj), null, false)
    .catch(e => { const dd = load(); dd.log.push('Erro sync auto: ' + e.message); save(dd); })
    .finally(() => { syncing = false; });
}
setTimeout(autoSync, 5000);
setInterval(autoSync, SYNC_MS);
