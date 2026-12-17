const { q, init } = require('../db');

module.exports = async (req, res) => {
  await init();
  const [log, pendProbe, pendSync, emp] = await Promise.all([
    q('SELECT msg FROM log ORDER BY id DESC LIMIT 60'),
    q("SELECT count(*)::int n FROM tasks WHERE kind='probe' AND status='pending'"),
    q("SELECT count(*)::int n FROM tasks WHERE kind='sync' AND status='pending'"),
    q('SELECT count(*)::int n, max(synced_at) last FROM empenhos'),
  ]);
  res.json({
    log: log.rows.map(x => x.msg).reverse(),
    pendingProbe: pendProbe.rows[0].n,
    pendingSync: pendSync.rows[0].n,
    totalEmpenhos: emp.rows[0].n,
    lastSync: emp.rows[0].last,
  });
};
