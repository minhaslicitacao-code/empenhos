const { q, init, logMsg } = require('../db');
const municipios = require('../municipios');

// POST /api/descobrir -> enfileira os 52 municipios para probing
module.exports = async (req, res) => {
  await init();
  await q("DELETE FROM tasks WHERE kind='probe'");
  const values = municipios.map(([nome, slugs], i) => `('probe', $${i + 1}::jsonb, 'pending')`).join(',');
  await q(
    `INSERT INTO tasks (kind, payload, status) VALUES ${values}`,
    municipios.map(([nome, slugs]) => JSON.stringify({ municipio: nome, slugs }))
  );
  const r = await q("SELECT count(*)::int n FROM tasks WHERE kind='probe' AND status='pending'");
  res.json({ ok: true, pending: r.rows[0].n });
};
