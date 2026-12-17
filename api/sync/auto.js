const { init, logMsg } = require('../../db');
const { enfileirar } = require('../../enfileirar');
const run = require('./run');

// GET /api/sync/auto — chamado pelo cron da Vercel: enfileira todos os CNPJs e processa até o limite da função
module.exports = async (req, res) => {
  await init();
  const e = await enfileirar(null, null, false);
  if (e.erro) return res.status(400).json(e);
  await logMsg(`Sync auto (cron) enfileirado: ${e.pending} combinações`);
  return run(req, res);
};
