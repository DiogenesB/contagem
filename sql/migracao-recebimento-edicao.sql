-- ═══════════════════════════════════════════════════════════════
-- RECEBIMENTO · QUEM CORRIGIU A CHEGADA
--
-- No painel (Recebimento → abrir a nota → Editar) dá para corrigir uma
-- chegada lançada errada. Fica gravado quem corrigiu e quando.
--
-- Rode uma vez no SQL Editor do Supabase. Pode rodar de novo.
-- ═══════════════════════════════════════════════════════════════
alter table recebimento_nf add column if not exists editado_por text;
alter table recebimento_nf add column if not exists editado_em  timestamptz;
notify pgrst, 'reload schema';
select count(*) filter (where column_name in ('editado_por','editado_em')) as colunas
  from information_schema.columns where table_name = 'recebimento_nf';
