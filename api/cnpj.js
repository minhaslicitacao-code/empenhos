const { q, init, soNumeros, fmtCnpj } = require('../db');

module.exports = async (req, res) => {
  await init();
  if (req.method === 'GET') {
    const r = await q('SELECT cnpj, nome, added_at FROM cnpjs ORDER BY added_at');
    return res.json(r.rows.map(x => ({ cnpj: x.cnpj, cnpjFmt: fmtCnpj(x.cnpj), nome: x.nome, addedAt: x.added_at })));
  }
  if (req.method === 'POST') {
    const c = soNumeros(req.body.cnpj);
    if (c.length !== 14) return res.status(400).json({ erro: 'CNPJ inválido' });
    await q('INSERT INTO cnpjs (cnpj, nome) VALUES ($1,$2) ON CONFLICT (cnpj) DO UPDATE SET nome=COALESCE(NULLIF(EXCLUDED.nome,\'\'),cnpjs.nome)', [c, req.body.nome || '']);
    return res.json({ ok: true });
  }
  if (req.method === 'DELETE') {
    const c = soNumeros(req.query.cnpj || (req.body && req.body.cnpj));
    await q('DELETE FROM cnpjs WHERE cnpj=$1', [c]);
    return res.json({ ok: true });
  }
  res.status(405).end();
};
