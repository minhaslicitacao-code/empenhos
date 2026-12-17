const { init, logMsg } = require('../db');
const { enfileirar } = require('../enfileirar');

// POST /api/sync {cnpj?, anos?, completo?} -> enfileira tarefas (cnpj x portal x entidade x ano)
module.exports = async (req, res) => {
  await init();
  const r = await enfileirar(req.body && req.body.cnpj, req.body && req.body.anos, !!(req.body && req.body.completo));
  if (r.erro) return res.status(400).json(r);
  await logMsg(`Sync enfileirado: ${r.pending} combinações (cnpj×portal×entidade×ano)`);
  res.json({ ok: true, pending: r.pending });
};
