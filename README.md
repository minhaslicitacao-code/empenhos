# Monitor CNPJ — Transparência RO

Cadastro de CNPJs + consulta de empenhos puxados automaticamente dos portais da
transparência dos municípios de Rondônia (sistema **Elotech** —
`transparencia.<municipio>.ro.gov.br`).

## Telas

- **Cadastro de CNPJ** — inclui/remove CNPJs monitorados
  (já vem semeado: 05.207.997/0001-79 e 84.558.808/0001-89)
- **Consulta de Empenhos** — filtros: período, nº empenho, empresa, CNPJ,
  nº processo, município e texto do item
- **Sincronização** — 1) descobre portais Elotech ativos nos 52 municípios;
  2) baixa empenhos + detalhe + itens dos CNPJs cadastrados em todas as
  entidades (prefeitura, câmara, fundos) dos 4 exercícios mais recentes

## Deploy (Vercel + Neon)

1. **Neon**: crie um projeto em https://neon.tech → copie a *connection string*.
2. **Vercel**: suba esta pasta (`vercel` CLI ou Git → Import).
3. Configure a variável de ambiente **`DATABASE_URL`** (Settings → Environment
   Variables) com a string do Neon. As tabelas são criadas automaticamente na
   primeira chamada.
4. Abra o site → aba **Sincronização** → `Descobrir portais` → `Sincronizar`.
   O sync roda em lotes (limite de 60 s/função); a tela chama até concluir.

## Estrutura

```
api/
  cnpj.js            CRUD de CNPJs monitorados
  portais.js         lista portais descobertos
  descobrir.js       enfileira probing dos 52 municípios
  descobrir/run.js   processa lote de probing (~8/chamada)
  sync.js            enfileira coleta (cnpj × portal × entidade × ano)
  sync/run.js        processa lote de coleta (~45 s/chamada)
  empenhos.js        consulta com filtros
  status.js          log + pendências
collector.js         cliente da API Elotech
municipios.js        52 municípios de RO + slugs candidatos
db.js                Neon (pool + schema)
public/index.html    as 3 telas
server.js            versão local legada (JSON em data/) — `node server.js`
```

## Notas

- Cobertura: só municípios com portal **Elotech**
  (`/portaltransparencia-api/`). Outros sistemas (Jaru, Ariquemes, PVH etc.)
  exigem conectores adicionais — o ponto de extensão é `collector.js`.
- O `server.js` local usa `data/db.json` (sem Postgres) para testes rápidos.
