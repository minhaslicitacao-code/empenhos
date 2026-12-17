// Neon Postgres - camada de dados
// DATABASE_URL = string de conexao do Neon (ex.: postgresql://user:pass@host/db?sslmode=require)
const { Pool } = require('@neondatabase/serverless');

let pool;
function getPool() {
  if (!pool) {
    if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL não configurada (Neon)');
    pool = new Pool({ connectionString: process.env.DATABASE_URL });
  }
  return pool;
}

async function q(text, params) {
  return getPool().query(text, params);
}

let ready = false;
async function init() {
  if (ready) return;
  await q(`
    CREATE TABLE IF NOT EXISTS cnpjs (
      cnpj varchar(14) PRIMARY KEY,
      nome text DEFAULT '',
      added_at timestamptz DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS portais (
      municipio text PRIMARY KEY,
      base text,
      ok boolean DEFAULT false,
      system text DEFAULT 'elotech',
      entidades jsonb DEFAULT '[]',
      extras jsonb DEFAULT '{}',
      checked_at timestamptz DEFAULT now()
    );
    ALTER TABLE portais ADD COLUMN IF NOT EXISTS system text DEFAULT 'elotech';
    ALTER TABLE portais ADD COLUMN IF NOT EXISTS extras jsonb DEFAULT '{}';
    CREATE TABLE IF NOT EXISTS empenhos (
      id bigserial PRIMARY KEY,
      municipio text, base text, entidade_id int, entidade text,
      empenho int, exercicio int, data date,
      fornecedor text, cnpj varchar(14), historico text,
      especie text, modalidade text, processo text, elemento text,
      valor numeric, anulado numeric, liquidado numeric,
      retido numeric, pago numeric, a_pagar numeric,
      itens jsonb DEFAULT '[]',
      doc_url text,
      entregue_manual boolean DEFAULT false,
      anulado_manual boolean DEFAULT false,
      criado_em timestamptz DEFAULT now(),
      synced_at timestamptz DEFAULT now(),
      UNIQUE (municipio, entidade_id, exercicio, empenho, cnpj)
    );
    ALTER TABLE empenhos ADD COLUMN IF NOT EXISTS doc_url text;
    ALTER TABLE empenhos ADD COLUMN IF NOT EXISTS entregue_manual boolean DEFAULT false;
    ALTER TABLE empenhos ADD COLUMN IF NOT EXISTS anulado_manual boolean DEFAULT false;
    ALTER TABLE empenhos ADD COLUMN IF NOT EXISTS criado_em timestamptz DEFAULT now();
    CREATE INDEX IF NOT EXISTS idx_emp_cnpj ON empenhos(cnpj);
    CREATE INDEX IF NOT EXISTS idx_emp_data ON empenhos(data);
    CREATE INDEX IF NOT EXISTS idx_emp_proc ON empenhos(processo);
    CREATE TABLE IF NOT EXISTS tasks (
      kind text,            -- 'probe' | 'sync'
      payload jsonb,        -- probe: {municipio,slugs} | sync: {cnpj,base,municipio,entidade_id,entidade,ano}
      status text DEFAULT 'pending',
      msg text DEFAULT '',
      created_at timestamptz DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS log (
      id bigserial PRIMARY KEY, msg text, ts timestamptz DEFAULT now()
    );`);
  ready = true;
}

async function logMsg(msg) {
  await q(`INSERT INTO log (msg) VALUES ($1)`, [msg]);
  await q(`DELETE FROM log WHERE id NOT IN (SELECT id FROM log ORDER BY id DESC LIMIT 300)`);
}

const soNumeros = s => (s || '').replace(/\D/g, '');
const fmtCnpj = s => soNumeros(s).replace(/(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})/, '$1.$2.$3/$4-$5');

module.exports = { q, init, logMsg, soNumeros, fmtCnpj };
