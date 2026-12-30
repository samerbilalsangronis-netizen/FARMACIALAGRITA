-- 018: las cajeras pueden agregar productos nuevos al catálogo (solo nombre y precio de venta en USD).
-- Se activa por farmacia con settings.cashier_products: encendido en FarmaWorld, que no lleva existencias,
-- y apagado en las farmacias que sí las llevan (Jauregui). La administración siempre puede usarlo.
-- Las cajeras no editan ni desactivan productos existentes ni cambian precios. No toca ventas ni precios actuales.
begin;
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

notify pgrst, 'reload schema';
commit;
