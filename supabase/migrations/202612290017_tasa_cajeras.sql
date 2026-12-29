-- 017: cualquier usuario activo (administración o cajera) puede registrar la tasa del día.
-- Cada farmacia guarda su propia tasa en su esquema (la versión de Jauregui se genera con scripts/sucursal-sql.mjs).
-- Las demás cajas de la misma farmacia la reciben en su próxima sincronización (cada 45 s con conexión).
-- La tasa queda firmada con el usuario que la registró. No toca tasas, ventas ni precios existentes.
begin;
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

notify pgrst, 'reload schema';
commit;
