-- ═══════════════════════════════════════════════════════════════
-- RECEBIMENTO · TIPO DA NOTA
--
-- normal        compra, transferência…
-- recusa        o cliente recusou a entrega; o remetente é o cliente
-- triangulacao  nota só fiscal (marcada no painel em "Entrou no ERP sem
--               chegada"): sai do recebimento
--
-- Rode uma vez no SQL Editor do Supabase. Pode rodar de novo.
-- ═══════════════════════════════════════════════════════════════
alter table recebimento_nf add column if not exists tipo_nota text not null default 'normal';
alter table recebimento_nf drop constraint if exists recebimento_nf_tipo_nota;
alter table recebimento_nf add constraint recebimento_nf_tipo_nota check (tipo_nota in ('normal', 'recusa', 'triangulacao'));
-- O que já foi registrado com "RECUSA" na observação vira recusa.
update recebimento_nf set tipo_nota = 'recusa' where tipo_nota = 'normal' and obs ilike '%recusa%';
notify pgrst, 'reload schema';
select tipo_nota, count(*) from recebimento_nf group by 1 order by 1;
