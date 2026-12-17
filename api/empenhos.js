const { q, init, soNumeros } = require('../db');

// GET /api/empenhos?cnpj=&empresa=&empenho=&processo=&municipio=&de=&ate=&item=&limit=
module.exports = async (req, res) => {
  await init();
  const s = req.query;
  const wh = [], par = [];
  const add = (cond, v) => { par.push(v); wh.push(cond.replace('$', '$' + par.length)); };

  if (s.cnpj) add('cnpj = $', soNumeros(s.cnpj));
  if (s.empresa) { par.push('%' + s.empresa.toLowerCase() + '%'); wh.push(`lower(fornecedor) LIKE $${par.length}`); }
  if (s.empenho) add('empenho = $', +s.empenho);
  if (s.processo) { par.push('%' + s.processo + '%'); wh.push(`processo LIKE $${par.length}`); }
  if (s.municipio) { par.push('%' + s.municipio.toLowerCase() + '%'); wh.push(`lower(municipio) LIKE $${par.length}`); }
  if (s.de) add('data >= $', s.de);
  if (s.ate) add('data <= $', s.ate);
  if (s.item) { par.push('%' + s.item.toLowerCase() + '%'); wh.push(`EXISTS (SELECT 1 FROM jsonb_array_elements(itens) i WHERE lower(i->>'esp') LIKE $${par.length})`); }
  const anulW = '(COALESCE(anulado_manual,false) OR (valor > 0 AND COALESCE(anulado,0) >= valor - 0.005))';
  const entW = '(pago > 0 OR liquidado >= valor - COALESCE(anulado,0) - 0.005 OR COALESCE(entregue_manual,false))';
  if (s.situacao === 'anulado') wh.push(anulW);
  if (s.situacao === 'pago') wh.push(`NOT ${anulW} AND ${entW}`);
  if (s.situacao === 'pendente') wh.push(`NOT ${anulW} AND NOT ${entW}`);

  const where = wh.length ? 'WHERE ' + wh.join(' AND ') : '';
  const limit = Math.min(+(s.limit || 500), 2000);
  const rows = await q(
    `SELECT municipio, entidade_id AS "entidadeId", entidade, empenho, exercicio, data, fornecedor, cnpj,
            historico, especie, modalidade, processo AS "noProcesso", elemento,
            valor, anulado, liquidado, retido, pago, a_pagar AS "aPagar", itens, doc_url AS "docUrl",
            entregue_manual AS "entregueManual", anulado_manual AS "anuladoManual",
            to_char(criado_em, 'YYYY-MM-DD') AS "criadoEm"
     FROM empenhos ${where} ORDER BY data DESC NULLS LAST LIMIT ${limit}`, par);
  const tot = await q(`SELECT count(*)::int n, COALESCE(sum(valor),0) v, COALESCE(sum(pago),0) p FROM empenhos ${where}`, par);
  res.json({ n: tot.rows[0].n, totais: tot.rows[0], empenhos: rows.rows });
};
