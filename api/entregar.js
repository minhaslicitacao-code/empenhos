const { q, init } = require('../db');

// POST /api/entregar {municipio, entidadeId, exercicio, empenho, cnpj, on, anulado}
// Marca/desmarca entrega ou anulação manual (orgao ainda nao atualizou o portal)
module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(405).end();
  await init();
  const b = req.body || {};
  const r = await q(
    `UPDATE empenhos SET entregue_manual = $1, anulado_manual = $2
     WHERE municipio = $3 AND entidade_id = $4 AND exercicio = $5 AND empenho = $6 AND cnpj = $7`,
    [!!b.on, !!b.anulado, b.municipio, +b.entidadeId || 0, +b.exercicio || 0, +b.empenho || 0, b.cnpj]);
  res.json({ ok: r.rowCount > 0 });
};
