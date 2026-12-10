-- ═══════════════════════════════════════════════════════════════
-- RECEBIMENTO · CADASTRO DE TRANSPORTADORAS E CLIENTES
--
-- Cresce sozinho: quando alguém registra uma chegada com uma
-- transportadora ou um cliente que ainda não existe, o nome entra aqui
-- e da próxima vez aparece na lista. No painel (Recebimento → Cadastros)
-- dá para corrigir um nome (vale também nas notas) ou excluir.
--
-- Nomes em maiúsculas, sem espaço sobrando; um nome por tipo.
--
-- Rode uma vez no SQL Editor do Supabase. Pode rodar de novo.
-- ═══════════════════════════════════════════════════════════════

create table if not exists recebimento_cadastro (
  id          bigint generated always as identity primary key,
  tipo        text not null check (tipo in ('transportadora', 'cliente')),
  nome        text not null,
  origem      text not null default 'digitado',   -- digitado · erp
  criado_por  text,
  created_at  timestamptz not null default now()
);
create unique index if not exists recebimento_cadastro_nome on recebimento_cadastro (tipo, upper(nome));

grant select, insert, update, delete on recebimento_cadastro to anon, authenticated;
alter table recebimento_cadastro enable row level security;
drop policy if exists "acesso do sistema" on recebimento_cadastro;
create policy "acesso do sistema" on recebimento_cadastro for all to anon, authenticated using (true) with check (true);

-- Começa com o que já existe: transportadoras e clientes já digitados no
-- recebimento, e os clientes das devoluções que estão no ERP.
insert into recebimento_cadastro (tipo, nome, origem)
select distinct 'transportadora', upper(regexp_replace(trim(transportadora), '\s+', ' ', 'g')), 'digitado'
  from recebimento_nf where coalesce(trim(transportadora), '') <> ''
on conflict do nothing;

insert into recebimento_cadastro (tipo, nome, origem)
select distinct 'cliente', upper(regexp_replace(trim(emitente), '\s+', ' ', 'g')), 'digitado'
  from recebimento_nf
 where coalesce(trim(emitente), '') <> ''
   and emitente !~* '^(simbiose|bioma|biagro|bio grass|cl )'
on conflict do nothing;

insert into recebimento_cadastro (tipo, nome, origem)
select distinct 'cliente', upper(regexp_replace(trim(cli_nome), '\s+', ' ', 'g')), 'erp'
  from erp_mov
 where tipo_mov = 'Entrada' and tes_desc ilike '%devol%' and coalesce(trim(cli_nome), '') <> ''
on conflict do nothing;

notify pgrst, 'reload schema';
