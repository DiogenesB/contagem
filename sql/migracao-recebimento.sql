-- ═══════════════════════════════════════════════════════════════
-- RECEBIMENTO DE NOTAS FISCAIS (PA e ME)
--
-- recebimento_nf     a chegada da nota, registrada pelo conferente
--                    no celular (NF, filial, remetente, transportadora,
--                    placa, volumes, armazém)
-- recebimento_guarda cada palete que o conferente guardou numa vaga
--
-- Os itens da nota (produto, lote, quantidade, armazém, validade) não
-- ficam aqui: a tela lê da erp_mov (robô das movimentações) quando a
-- nota dá entrada no ERP, pelo número da NF e pela filial.
--
-- Rode uma vez no SQL Editor do Supabase. Pode rodar de novo.
-- ═══════════════════════════════════════════════════════════════

create table if not exists recebimento_nf (
  id              bigint generated always as identity primary key,
  filial          text,                 -- 010001 · 020006 · 090010
  nf              text not null,        -- número sem zeros à esquerda
  serie           text,
  emitente        text,                 -- remetente da nota
  transportadora  text,
  placa           text,
  motorista       text,
  volumes         numeric,
  armazem         text,                 -- armazém que o conferente indicou
  obs             text,
  chegou_em       timestamptz not null default now(),
  chegou_por      text,
  cancelado       boolean not null default false,
  cancelado_por   text,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz
);
create index if not exists recebimento_nf_nf on recebimento_nf (filial, nf);

create table if not exists recebimento_guarda (
  id              bigint generated always as identity primary key,
  rec_id          bigint not null references recebimento_nf (id) on delete cascade,
  codigo          text not null,
  produto_nome    text,
  lote            text,
  armazem         text,
  quantidade      numeric not null check (quantidade > 0),
  posicao         text not null,
  feito_por       text,
  created_at      timestamptz not null default now()
);
create index if not exists recebimento_guarda_rec on recebimento_guarda (rec_id);

-- Mesmo acesso das outras tabelas do sistema (chave publicável).
grant select, insert, update, delete on recebimento_nf, recebimento_guarda to anon, authenticated;
alter table recebimento_nf     enable row level security;
alter table recebimento_guarda enable row level security;
drop policy if exists "acesso do sistema" on recebimento_nf;
drop policy if exists "acesso do sistema" on recebimento_guarda;
create policy "acesso do sistema" on recebimento_nf     for all to anon, authenticated using (true) with check (true);
create policy "acesso do sistema" on recebimento_guarda for all to anon, authenticated using (true) with check (true);

notify pgrst, 'reload schema';
