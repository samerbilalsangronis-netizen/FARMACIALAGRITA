-- Las cajeras ya no reciben importes en los cierres ni en los paneles de caja.
-- Solo administración ve cobros, totales, descuentos y subtotales. Las cajeras
-- conservan la cantidad de ventas, las unidades y los productos vendidos.
-- Las funciones originales pasan al esquema privado y se publican envolturas
-- que recortan el resumen cuando quien consulta no es administrador.
begin;

create function private.cashier_summary(summary jsonb) returns jsonb
language sql immutable set search_path = '' as $$
  select case when summary is null or jsonb_typeof(summary) <> 'object' then summary else jsonb_build_object(
    'sales', coalesce(summary->'sales', '0'::jsonb),
    'units', coalesce(summary->'units', '0'::jsonb),
    'products', coalesce((select jsonb_agg(p - 'subtotal' order by n)
      from jsonb_array_elements(case when jsonb_typeof(summary->'products') = 'array' then summary->'products' else '[]'::jsonb end) with ordinality x(p, n)), '[]'::jsonb)
  ) end
$$;

create function private.cashier_entries(entries jsonb) returns jsonb
language sql immutable set search_path = '' as $$
  select case when entries is null or jsonb_typeof(entries) <> 'array' then entries else coalesce((
    select jsonb_agg(
      case when jsonb_typeof(e) <> 'object' then e else
        e || (case when e ? 'summary' then jsonb_build_object('summary', private.cashier_summary(e->'summary')) else '{}'::jsonb end)
          || (case when jsonb_typeof(e->'closure') = 'object' then jsonb_build_object('closure',
               (e->'closure') || jsonb_build_object('summary', private.cashier_summary(e->'closure'->'summary'))) else '{}'::jsonb end)
      end order by n)
    from jsonb_array_elements(entries) with ordinality x(e, n)), '[]'::jsonb) end
$$;

alter function public.register_shift_day(date) rename to register_shift_day_full;
alter function public.register_shift_day_full(date) set schema private;
alter function public.register_day(date) rename to register_day_full;
alter function public.register_day_full(date) set schema private;
alter function public.register_overview() rename to register_overview_full;
alter function public.register_overview_full() set schema private;

create function public.register_shift_day(report_day date) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare result jsonb := private.register_shift_day_full(report_day);
begin
  return case when private.app_role() = 'admin' then result else private.cashier_entries(result) end;
end $$;

create function public.register_day(report_day date) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare result jsonb := private.register_day_full(report_day);
begin
  return case when private.app_role() = 'admin' then result else private.cashier_entries(result) end;
end $$;

create function public.register_overview() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare result jsonb := private.register_overview_full();
begin
  return case when private.app_role() = 'admin' then result else private.cashier_entries(result) end;
end $$;

revoke execute on function private.cashier_summary(jsonb), private.cashier_entries(jsonb),
  private.register_shift_day_full(date), private.register_day_full(date), private.register_overview_full()
  from public, anon, authenticated;
revoke execute on function public.register_shift_day(date), public.register_day(date), public.register_overview() from public, anon;
grant execute on function public.register_shift_day(date), public.register_day(date), public.register_overview() to authenticated;

notify pgrst, 'reload schema';
commit;
