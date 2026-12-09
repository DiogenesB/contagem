-- ═══════════════════════════════════════════════════════════════
-- RECEBIMENTO DE NOTAS FISCAIS (PA e ME)
--
-- recebimento_nf    uma nota: chegada (conferente), XML (painel),
--                   conferência, problema e resolução
-- recebimento_item  os itens da nota, lidos do XML: produto, lote,
--                   fabricação, validade, quantidade; o que o
--                   conferente apontou e onde foi guardado
--
-- A entrada no ERP não fica gravada aqui: a tela lê da erp_mov (robô
-- das movimentações) pelo número da NF e pela filial.
--
-- Rode uma vez no SQL Editor do Supabase. Pode rodar de novo.
-- ═══════════════════════════════════════════════════════════════

create table if not exists recebimento_nf (
  id              bigint generated always as identity primary key,
  filial          text,                 -- 010001 · 020006 · 090010
  nf              text not null,        -- número sem zeros à esquerda
  serie           text,
  chave           text,                 -- chave de 44 dígitos (do XML)
  emitente_cnpj   text,
  emitente        text,                 -- remetente da nota
  natureza        text,                 -- natureza da operação (XML)
  emissao         timestamptz,
  transportadora  text,
  placa           text,
  motorista       text,
  volumes         numeric,
  especie         text,
  peso            numeric,
  valor           numeric,
  pedido_ref      text,                 -- "Pedido: 015656" das informações da nota
  armazem         text,                 -- armazém que o conferente indicou
  chegou_em       timestamptz,
  chegou_por      text,
  xml_em          timestamptz,
  xml_por         text,
  conferencia     text check (conferencia in ('ok', 'problema')),
  conferido_em    timestamptz,
  conferido_por   text,
  conf_obs        text,
  resolvido_em    timestamptz,
  resolvido_por   text,
  resolucao       text,
  cancelado       boolean not null default false,
  cancelado_por   text,
  obs             text,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz
);
create index if not exists recebimento_nf_nf on recebimento_nf (filial, nf);
create unique index if not exists recebimento_nf_chave on recebimento_nf (chave) where chave is not null;

create table if not exists recebimento_item (
  id              bigint generated always as identity primary key,
  rec_id          bigint not null references recebimento_nf (id) on delete cascade,
  n_item          int,
  codigo          text,                 -- código do emitente (cProd)
  descricao       text,
  un              text,
  quantidade      numeric,
  lote            text,
  dt_fabricacao   date,
  dt_validade     date,
  valor           numeric,
  conf            text check (conf in ('ok', 'problema')),
  conf_tipo       text,                 -- falta · sobra · avaria · lote diferente · produto trocado · outro
  conf_qtd        numeric,              -- quantidade que chegou de fato
  conf_obs        text,
  conferido_por   text,
  conferido_em    timestamptz,
  guardado        numeric not null default 0,
  guardas         jsonb not null default '[]'::jsonb,   -- [{ pos, qtd, por, em, codigo, armazem }]
  created_at      timestamptz not null default now()
);
create index if not exists recebimento_item_rec on recebimento_item (rec_id);
create index if not exists recebimento_item_lote on recebimento_item (lote);

-- Mesmo acesso das outras tabelas do sistema (chave publicável).
grant select, insert, update, delete on recebimento_nf, recebimento_item to anon, authenticated;
alter table recebimento_nf   enable row level security;
alter table recebimento_item enable row level security;
drop policy if exists "acesso do sistema" on recebimento_nf;
drop policy if exists "acesso do sistema" on recebimento_item;
create policy "acesso do sistema" on recebimento_nf   for all to anon, authenticated using (true) with check (true);
create policy "acesso do sistema" on recebimento_item for all to anon, authenticated using (true) with check (true);

notify pgrst, 'reload schema';
