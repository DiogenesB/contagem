-- ═══════════════════════════════════════════════════════════════
-- RECEBIMENTO · HORA EM QUE A NOTA APARECEU NO ERP
--
-- A erp_mov só traz a data da nota, não a hora do lançamento. Para
-- medir "chegada → entrada no ERP", grava em recebimento_nf a hora em
-- que o robô das movimentações trouxe a nota de entrada pela primeira
-- vez (precisão: o intervalo do robô, uma hora).
--
-- O gatilho nunca derruba a importação do robô: qualquer erro dentro
-- dele é ignorado.
--
-- Rode uma vez no SQL Editor do Supabase (depois de
-- migracao-recebimento.sql). Pode rodar de novo.
-- ═══════════════════════════════════════════════════════════════

alter table recebimento_nf add column if not exists erp_visto_em timestamptz;

create or replace function recebimento_marcar_erp() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.tipo_mov = 'Entrada' and new.nf is not null then
    begin
      update recebimento_nf
         set erp_visto_em = now()
       where erp_visto_em is null
         and cancelado = false
         and filial = trim(new.filial)
         and nf = ltrim(regexp_replace(new.nf, '\D', '', 'g'), '0');
    exception when others then
      null;   -- o recebimento não pode atrapalhar o robô
    end;
  end if;
  return new;
end;
$$;

drop trigger if exists recebimento_marcar_erp on erp_mov;
create trigger recebimento_marcar_erp after insert on erp_mov
  for each row execute function recebimento_marcar_erp();

-- Nota que já estava no ERP quando o gatilho foi criado: usa agora.
update recebimento_nf r
   set erp_visto_em = now()
 where r.erp_visto_em is null
   and exists (select 1 from erp_mov e
                where e.tipo_mov = 'Entrada'
                  and trim(e.filial) = r.filial
                  and ltrim(regexp_replace(e.nf, '\D', '', 'g'), '0') = r.nf);

notify pgrst, 'reload schema';
