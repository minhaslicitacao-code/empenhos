const { q, init, logMsg, fmtCnpj } = require('../../db');
const { empenhosCnpj, detalhe, itens, exercicios } = require('../../collector');
const fiorilli = require('../../collector-fiorilli');
const betha = require('../../collector-betha');
const livewire = require('../../collector-livewire');

const BUDGET_MS = 45000; // margem para limite da funcao serverless
const ANO_CORRENTE = new Date().getFullYear();
const quitado = a => isFinite(+a.valor) && isFinite(+a.pago) && +a.pago >= +a.valor - (+a.anulado || 0) - 0.005;
// em ano anterior e !completo: so insere pendente (nao pago/nao entregue)
const mantem = (a, completo) => completo || !a.exercicio || a.exercicio >= ANO_CORRENTE || !quitado(a);

const INSERT = `INSERT INTO empenhos
  (municipio, base, entidade_id, entidade, empenho, exercicio, data, fornecedor, cnpj,
   historico, especie, modalidade, processo, elemento,
   valor, anulado, liquidado, retido, pago, a_pagar, itens, doc_url, synced_at)
  VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,now())
  ON CONFLICT (municipio, entidade_id, exercicio, empenho, cnpj) DO UPDATE SET
   data=EXCLUDED.data, fornecedor=EXCLUDED.fornecedor, historico=EXCLUDED.historico,
   especie=EXCLUDED.especie, modalidade=EXCLUDED.modalidade, processo=EXCLUDED.processo,
   elemento=EXCLUDED.elemento, valor=EXCLUDED.valor, anulado=EXCLUDED.anulado,
   liquidado=EXCLUDED.liquidado, retido=EXCLUDED.retido, pago=EXCLUDED.pago,
   a_pagar=EXCLUDED.a_pagar, itens=EXCLUDED.itens, doc_url=EXCLUDED.doc_url, synced_at=now()`;

async function insere(a) {
  await q(INSERT, [a.municipio, a.base, a.entidadeId, a.entidade, a.empenho, a.exercicio, a.data,
    a.fornecedor, a.cnpj, a.historico, a.especie, a.modalidade, String(a.noProcesso || ''),
    a.elemento, a.valor, a.anulado, a.liquidado, a.retido, a.pago, a.aPagar, JSON.stringify(a.itens),
    a.docUrl || null]);
}

module.exports = async (req, res) => {
  await init();
  const t0 = Date.now();
  let processadas = 0, inseridos = 0;

  while (Date.now() - t0 < BUDGET_MS) {
    const t = await q("SELECT ctid, payload FROM tasks WHERE kind='sync' AND status='pending' ORDER BY ctid LIMIT 1");
    if (!t.rows.length) break;
    const { ctid, payload: p } = t.rows[0];
    try {
      if (p.system === 'fiorilli') {
        const portal = { municipio: p.municipio, base: p.base, poderes: p.poderes, exercicios: p.exercicios };
        let anos = p.ano ? [p.ano] : (p.exercicios || []).slice(0, 4);
        if (!anos.length) anos = [new Date().getFullYear(), new Date().getFullYear() - 1];
        const codif = await fiorilli.encontrarCodif(p.base, p.cnpj, anos);
        if (!codif) { await q("UPDATE tasks SET status='done', msg='fornecedor nao cadastrado' WHERE ctid=$1", [ctid]); processadas++; continue; }
        for (const ano of anos) {
          if (Date.now() - t0 > BUDGET_MS) throw new Error('BUDGET');
          const l = await fiorilli.syncAno(p.cnpj, portal, codif, ano, true, { somentePendentes: !p.completo, anoCorrente: ANO_CORRENTE });
          if (l.length) await logMsg(`${p.municipio} · ${ano}: ${l.length} empenho(s)`);
          for (const a of l) { if (mantem(a, p.completo)) { await insere(a); inseridos++; } }
        }
        await q("UPDATE tasks SET status='done' WHERE ctid=$1", [ctid]);
        processadas++;
        continue;
      }
      if (p.system === 'betha') {
        const portal = { municipio: p.municipio, base: p.base, cfg: p.cfg };
        const l = await betha.syncCnpj(p.cnpj, portal, p.ano ? [p.ano] : null, null, true, { somentePendentes: !p.completo, anoCorrente: ANO_CORRENTE });
        if (l.length) await logMsg(`${p.municipio}: ${l.length} empenho(s)`);
        for (const a of l) { if (mantem(a, p.completo)) { await insere(a); inseridos++; } }
        await q("UPDATE tasks SET status='done' WHERE ctid=$1", [ctid]);
        processadas++;
        continue;
      }
      if (p.system === 'livewire') {
        const portal = { municipio: p.municipio, base: p.base, cfg: p.cfg };
        const l = await livewire.syncCnpj(p.cnpj, portal, p.ano ? [p.ano] : null, m => logMsg(m), true, { somentePendentes: !p.completo, anoCorrente: ANO_CORRENTE });
        for (const a of l) { if (mantem(a, p.completo)) { await insere(a); inseridos++; } }
        await q("UPDATE tasks SET status='done' WHERE ctid=$1", [ctid]);
        processadas++;
        continue;
      }

      let anos = p.ano ? [p.ano] : (await exercicios(p.base, p.entidade_id)).slice(0, 4);
      for (const ano of anos) {
        let lista;
        try { lista = await empenhosCnpj(p.base, p.entidade_id, ano, p.cnpj); }
        catch (e) { await logMsg(`${p.municipio}/${p.entidade_id}/${ano}: ${e.message}`); continue; }
        if (!lista.length) continue;
        await logMsg(`${p.municipio} · ${p.entidade} · ${ano}: ${lista.length} empenho(s)`);
        for (const e of lista) {
          if (Date.now() - t0 > BUDGET_MS) throw new Error('BUDGET');
          // ano anterior quitado: pula detalhe e nao insere
          if (!p.completo && ano < ANO_CORRENTE &&
              isFinite(+e.valorEmpenhado) && +e.valorPago >= +e.valorEmpenhado - (+e.valorAnulado || 0) - 0.005) continue;
          let det = {}, its = [];
          try { det = await detalhe(p.base, p.entidade_id, ano, e.empenho); } catch (_) {}
          try { its = await itens(p.base, p.entidade_id, ano, e.empenho); } catch (_) {}
          await insere({
            municipio: p.municipio, base: p.base, entidadeId: p.entidade_id, entidade: p.entidade,
            empenho: e.empenho, exercicio: ano, data: det.data || e.data,
            fornecedor: det.nome || (e.nome || '').replace(/^[\d.\/*-]+ - /, ''),
            cnpj: (det.cnpj || p.cnpj || '').replace(/\D/g, ''),
            historico: det.historico || e.historico || '', especie: det.especie || '',
            modalidade: det.modalidade || '', noProcesso: det.noProcesso || '',
            elemento: det.descricaoElemento || '',
            valor: +(det.valor ?? e.valorEmpenhado ?? 0), anulado: +(det.valorAnulado ?? e.valorAnulado ?? 0),
            liquidado: +(det.valorLiquidado ?? e.valorLiquidado ?? 0), retido: +(det.valorRetido ?? e.valorRetido ?? 0),
            pago: +(det.valorPago ?? e.valorPago ?? 0), aPagar: +(det.valorAPagar ?? e.valorAPagar ?? 0),
            itens: its.map(i => ({ esp: (i.especificacao || '').replace(/\s+/g, ' ').trim(), q: i.quantidade, un: i.unidade, vu: i.valorUnitario, vt: i.valorTotal })),
            docUrl: `${p.base}/portaltransparencia-api/empenhos/nota-empenho?entidade=${p.entidade_id}&exercicio=${ano}&empenho=${e.empenho}&unidadeOrcamentaria=0101${det.id ? '&id=' + det.id : ''}`,
          });
          inseridos++;
        }
      }
      await q("UPDATE tasks SET status='done' WHERE ctid=$1", [ctid]);
      processadas++;
    } catch (e) {
      if (e.message === 'BUDGET') break; // reprocessa na proxima chamada
      await q("UPDATE tasks SET status='error', msg=$2 WHERE ctid=$1", [ctid, e.message]);
    }
  }
  const r = await q("SELECT count(*)::int n FROM tasks WHERE kind='sync' AND status='pending'");
  if (!r.rows[0].n) await logMsg(`Sync concluído — ${inseridos} registros atualizados nesta rodada.`);
  res.json({ processadas, inseridos, remaining: r.rows[0].n, cnpj: fmtCnpj });
};
