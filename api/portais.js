const { q, init } = require('../db');

module.exports = async (req, res) => {
  await init();
  const r = await q('SELECT municipio, base, ok, system, entidades FROM portais ORDER BY municipio');
  res.json(r.rows);
};
