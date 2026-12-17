const { q, soNumeros } = require('./db');

// Enfileira tarefas de sync (cnpj x portal x entidade x ano). Retorna {pending} ou {erro}.
async function enfileirar(cnpjAlvo, anos, completo) {
  const alvo = cnpjAlvo ? [soNumeros(cnpjAlvo)]
    : (await q('SELECT cnpj FROM cnpjs')).rows.map(x => x.cnpj);
  if (!alvo.length) return { erro: 'Cadastre um CNPJ antes' };
  const portais = (await q('SELECT municipio, base, entidades, extras, system FROM portais WHERE ok')).rows;
  if (!portais.length) return { erro: 'Rode a descoberta de portais antes' };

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
  return { pending: tasks.length };
}

module.exports = { enfileirar };
