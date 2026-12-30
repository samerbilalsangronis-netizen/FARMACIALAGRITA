-- Las cajeras de FarmaWorld pueden agregar productos nuevos (nombre y precio de venta en USD).
-- En Farmacia Jauregui queda APAGADO: allí solo la administración agrega productos, porque lleva existencias.
-- Ejecútalo UNA vez en Supabase → SQL Editor (se puede repetir sin problema).
-- No modifica productos, precios, ventas ni usuarios existentes.
begin;

-- ===== FarmaWorld =====
select pg_advisory_xact_lock(50422);

alter table public.settings add column if not exists cashier_products boolean not null default false;
update public.settings set cashier_products = not stock_tracking where id;

create or replace function public.add_product(product_name text, sale_price numeric)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare actor uuid := private.require_role(false); clean text := regexp_replace(btrim(coalesce(product_name,'')),'\s+',' ','g');
  same text; p public.products;
begin
  perform pg_advisory_xact_lock(50422);
  if private.app_role() <> 'admin' and not (select cashier_products from public.settings where id) then
    raise exception 'Operación no autorizada' using errcode = '42501';
  end if;
  if length(clean) not between 3 and 200 then raise exception 'Escribe el nombre del producto (de 3 a 200 caracteres)'; end if;
  if sale_price is null or sale_price <= 0 or sale_price > 1000000 or sale_price <> round(sale_price,2) then
    raise exception 'Indica un precio de venta en USD mayor que 0, con hasta dos decimales';
  end if;
  select name into same from public.products
    where upper(regexp_replace(translate(btrim(name),'áéíóúüÁÉÍÓÚÜñÑ','aeiouuAEIOUUnN'),'\s+',' ','g'))
        = upper(translate(clean,'áéíóúüÁÉÍÓÚÜñÑ','aeiouuAEIOUUnN'))
    limit 1;
  if same is not null then raise exception 'Ya existe un producto con ese nombre: %', same; end if;
  p := private.write_product_core(actor,
    jsonb_build_object('code','FW-'||upper(left(replace(gen_random_uuid()::text,'-',''),10)),'name',clean,'price',sale_price,'active',true), null);
  insert into public.audit_logs(actor_id,action,entity_id,detail)
    values(actor,'product.add',p.id,jsonb_build_object('name',p.name,'price',p.price,'role',private.app_role()));
  return jsonb_build_object('id',p.id,'code',p.code,'name',p.name,'price',p.price);
end $$;
revoke execute on function public.add_product(text,numeric) from public, anon;
grant execute on function public.add_product(text,numeric) to authenticated;

-- ===== Farmacia Jauregui (queda apagado) =====
select pg_advisory_xact_lock(50422);

alter table lagrita.settings add column if not exists cashier_products boolean not null default false;
update lagrita.settings set cashier_products = not stock_tracking where id;

create or replace function lagrita.add_product(product_name text, sale_price numeric)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare actor uuid := lagrita_private.require_role(false); clean text := regexp_replace(btrim(coalesce(product_name,'')),'\s+',' ','g');
  same text; p lagrita.products;
begin
  perform pg_advisory_xact_lock(50422);
  if lagrita_private.app_role() <> 'admin' and not (select cashier_products from lagrita.settings where id) then
    raise exception 'Operación no autorizada' using errcode = '42501';
  end if;
  if length(clean) not between 3 and 200 then raise exception 'Escribe el nombre del producto (de 3 a 200 caracteres)'; end if;
  if sale_price is null or sale_price <= 0 or sale_price > 1000000 or sale_price <> round(sale_price,2) then
    raise exception 'Indica un precio de venta en USD mayor que 0, con hasta dos decimales';
  end if;
  select name into same from lagrita.products
    where upper(regexp_replace(translate(btrim(name),'áéíóúüÁÉÍÓÚÜñÑ','aeiouuAEIOUUnN'),'\s+',' ','g'))
        = upper(translate(clean,'áéíóúüÁÉÍÓÚÜñÑ','aeiouuAEIOUUnN'))
    limit 1;
  if same is not null then raise exception 'Ya existe un producto con ese nombre: %', same; end if;
  p := lagrita_private.write_product_core(actor,
    jsonb_build_object('code','FW-'||upper(left(replace(gen_random_uuid()::text,'-',''),10)),'name',clean,'price',sale_price,'active',true), null);
  insert into lagrita.audit_logs(actor_id,action,entity_id,detail)
    values(actor,'product.add',p.id,jsonb_build_object('name',p.name,'price',p.price,'role',lagrita_private.app_role()));
  return jsonb_build_object('id',p.id,'code',p.code,'name',p.name,'price',p.price);
end $$;
revoke execute on function lagrita.add_product(text,numeric) from public, anon;
grant execute on function lagrita.add_product(text,numeric) to authenticated;

commit;
notify pgrst, 'reload schema';

-- Resultado esperado: FarmaWorld = true, Jauregui = false.
select 'FarmaWorld' as farmacia, cashier_products as cajeras_agregan_productos from public.settings
union all select 'Jauregui', cashier_products from lagrita.settings;
