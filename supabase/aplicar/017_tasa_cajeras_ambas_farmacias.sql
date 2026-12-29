-- Tasa del día para todas las cajeras y la administración, en las DOS farmacias.
-- Ejecútalo UNA vez en Supabase → SQL Editor (se puede repetir sin problema).
-- FarmaWorld (public) y Farmacia Jauregui (lagrita) quedan cada una con su propia tasa.
-- No modifica tasas, ventas, precios ni usuarios existentes.
begin;

-- ===== FarmaWorld =====
select pg_advisory_xact_lock(50422);

create or replace function public.set_rate(ves_per_usd numeric, cop_per_usd numeric, note text default '')
returns uuid language plpgsql security definer set search_path = ''
as $$
declare actor uuid := private.require_role(false); rate_id uuid; who text;
begin
  if ves_per_usd is null or cop_per_usd is null or ves_per_usd <= 0 or cop_per_usd <= 0 then
    raise exception 'Ingresa tasas positivas';
  end if;
  perform pg_advisory_xact_lock(50422);
  select username into who from public.profiles where id = actor;
  insert into public.exchange_rates(ves,cop,note,created_by)
    values(ves_per_usd,cop_per_usd,left(coalesce(nullif(btrim(note),''),'Registrada por ' || coalesce(who,'usuario')),500),actor)
    returning id into rate_id;
  insert into public.audit_logs(actor_id,action,entity_id) values(actor,'rate.create',rate_id);
  return rate_id;
end $$;
revoke execute on function public.set_rate(numeric,numeric,text) from public, anon;
grant execute on function public.set_rate(numeric,numeric,text) to authenticated;

-- ===== Farmacia Jauregui =====
select pg_advisory_xact_lock(50422);

create or replace function lagrita.set_rate(ves_per_usd numeric, cop_per_usd numeric, note text default '')
returns uuid language plpgsql security definer set search_path = ''
as $$
declare actor uuid := lagrita_private.require_role(false); rate_id uuid; who text;
begin
  if ves_per_usd is null or cop_per_usd is null or ves_per_usd <= 0 or cop_per_usd <= 0 then
    raise exception 'Ingresa tasas positivas';
  end if;
  perform pg_advisory_xact_lock(50422);
  select username into who from lagrita.profiles where id = actor;
  insert into lagrita.exchange_rates(ves,cop,note,created_by)
    values(ves_per_usd,cop_per_usd,left(coalesce(nullif(btrim(note),''),'Registrada por ' || coalesce(who,'usuario')),500),actor)
    returning id into rate_id;
  insert into lagrita.audit_logs(actor_id,action,entity_id) values(actor,'rate.create',rate_id);
  return rate_id;
end $$;
revoke execute on function lagrita.set_rate(numeric,numeric,text) from public, anon;
grant execute on function lagrita.set_rate(numeric,numeric,text) to authenticated;

commit;
notify pgrst, 'reload schema';
