const { q, init, logMsg, soNumeros } = require('../db');

// POST /api/sync {cnpj?, anos?} -> enfileira tarefas (cnpj x portal x entidade x ano)
module.exports = async (req, res) => {
  await init();
  const alvo = req.body && req.body.cnpj ? [soNumeros(req.body.cnpj)]
    : (await q('SELECT cnpj FROM cnpjs')).rows.map(x => x.cnpj);
  if (!alvo.length) return res.status(400).json({ erro: 'Cadastre um CNPJ antes' });
  const portais = (await q('SELECT municipio, base, entidades, extras, system FROM portais WHERE ok')).rows;
  if (!portais.length) return res.status(400).json({ erro: 'Rode a descoberta de portais antes' });

  const anos = req.body && req.body.anos;
  // completo=true traz tudo do periodo; default: anos anteriores so empenhos pendentes
  const completo = !!(req.body && req.body.completo);
  await q("DELETE FROM tasks WHERE kind='sync' AND status='pending'");
  const tasks = [];
  for (const cnpj of alvo)
    for (const p of portais)
      if (p.system === 'fiorilli' || p.system === 'betha' || p.system === 'livewire') {
        // fiorilli/betha/livewire: uma task por (cnpj, portal) - entidades cobertas internamente
        const base = { cnpj, base: p.base, municipio: p.municipio, system: p.system, entidade_id: null, entidade: '*', poderes: p.extras?.poderes || [], exercicios: p.extras?.exercicios || [], cfg: p.extras?.cfg || null, completo };
        if (anos && anos.length) for (const ano of anos) tasks.push({ ...base, ano });
        else tasks.push({ ...base, ano: null });
      } else {
        for (const e of p.entidades) {
          if (anos && anos.length) for (const ano of anos) tasks.push({ cnpj, base: p.base, municipio: p.municipio, entidade_id: e.id, entidade: e.nome, ano, completo });
          else tasks.push({ cnpj, base: p.base, municipio: p.municipio, entidade_id: e.id, entidade: e.nome, ano: null, completo });
        }
      }
  const CH = 200;
  for (let i = 0; i < tasks.length; i += CH) {
    const chunk = tasks.slice(i, i + CH);
    const ph = chunk.map((_, j) => `('sync', $${j + 1}::jsonb, 'pending')`).join(',');
    await q(`INSERT INTO tasks (kind, payload, status) VALUES ${ph}`, chunk.map(t => JSON.stringify(t)));
  }
  await logMsg(`Sync enfileirado: ${tasks.length} combinações (cnpj×portal×entidade×ano)`);
  res.json({ ok: true, pending: tasks.length });
};
