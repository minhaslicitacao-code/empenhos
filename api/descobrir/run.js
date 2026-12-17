const { q, init, logMsg } = require('../db');
const { detectarSistema } = require('../../collector');

// POST /api/descobrir/run -> processa um lote de municipios pendentes
module.exports = async (req, res) => {
  await init();
  const batch = await q("SELECT ctid, payload FROM tasks WHERE kind='probe' AND status='pending' LIMIT 8");
  await Promise.all(batch.rows.map(async t => {
    const { municipio, slugs } = t.payload;
    let found = null;
    for (const slug of slugs) {
      for (const base of [`https://transparencia.${slug}.ro.gov.br`, `https://portaltransparencia.${slug}.ro.gov.br`, `https://${slug}.oxy.elotech.com.br`]) {
        try {
          const det = await detectarSistema(base);
          if (det) { found = { base, ...det }; break; }
        } catch (_) {}
      }
      if (found) break;
    }
    const extras = found ? { exercicios: found.exercicios || [], poderes: found.poderes || [], cfg: found.cfg || null } : {};
    await q(`INSERT INTO portais (municipio, base, ok, system, entidades, extras) VALUES ($1,$2,$3,$4,$5,$6)
             ON CONFLICT (municipio) DO UPDATE SET base=EXCLUDED.base, ok=EXCLUDED.ok, system=EXCLUDED.system,
               entidades=EXCLUDED.entidades, extras=EXCLUDED.extras, checked_at=now()`,
      [municipio, found ? found.base : '', !!found, found ? found.system : '', JSON.stringify(found ? found.entidades : []), JSON.stringify(extras)]);
    await logMsg(found
      ? `${municipio}: ${found.base} [${found.system}] (${found.entidades.length} entidades)`
      : `${municipio}: sem portal suportado`);
    await q("UPDATE tasks SET status='done' WHERE ctid=$1", [t.ctid]);
  }));
  const r = await q("SELECT count(*)::int n FROM tasks WHERE kind='probe' AND status='pending'");
  if (!r.rows[0].n) {
    const ok = await q("SELECT system, count(*)::int n FROM portais WHERE ok GROUP BY system ORDER BY 2 DESC");
    await logMsg('Descoberta concluída: ' + ok.rows.map(x => `${x.n} ${x.system}`).join(', '));
  }
  res.json({ done: batch.rows.length, remaining: r.rows[0].n });
};
