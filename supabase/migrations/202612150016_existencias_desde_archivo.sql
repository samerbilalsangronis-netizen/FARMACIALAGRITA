-- 016: existencias diarias desde el archivo del sistema principal.
-- Solo actúa en farmacias con control de existencias (Farmacia Jauregui). En FarmaWorld,
-- que trabaja sin existencias, la función rechaza cualquier llamada y no cambia nada.
-- Cada producto del archivo queda con la existencia indicada; la diferencia se registra
-- como un ajuste auditado. Los productos que no están en el archivo no se tocan.
begin;

create function public.sync_stock(import_id uuid, filename text, rows jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := private.require_role(true);
  previous public.inventory_imports;
  r jsonb;
  p public.products;
  target integer;
  changed integer := 0;
  unchanged integer := 0;
  missing integer := 0;
  result jsonb;
begin
  if not coalesce((select stock_tracking from public.settings where id), false) then
    raise exception 'Esta farmacia trabaja sin control de existencias';
  end if;
  if import_id is null or coalesce(jsonb_typeof(rows),'') <> 'array' or jsonb_array_length(rows) not between 1 and 5000 then
    raise exception 'Envía entre 1 y 5000 existencias por lote';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(import_id::text,1));
  select * into previous from public.inventory_imports where id = import_id;
  if found then
    if previous.actor_id <> actor or previous.payload <> rows or previous.filename <> left(filename,255) then
      raise exception 'El identificador de importación ya está en uso';
    end if;
    return previous.summary;
  end if;
  perform pg_advisory_xact_lock(50422);
  for r in select value from jsonb_array_elements(rows) order by value->>'code' loop
    if coalesce(r->>'stock','') !~ '^\d{1,9}$' or length(coalesce(btrim(r->>'code'),'')) not between 1 and 60 then
      raise exception 'Existencia inválida para %', coalesce(r->>'code','un producto sin código');
    end if;
    target := (r->>'stock')::integer;
    select * into p from public.products where code = upper(btrim(r->>'code')) for update;
    if p.id is null then missing := missing + 1; continue; end if;
    if p.stock = target then unchanged := unchanged + 1; continue; end if;
    update public.products set stock = target, updated_at = clock_timestamp() where id = p.id;
    insert into public.inventory_movements(product_id,actor_id,kind,delta,stock_after,note)
      values(p.id,actor,'adjustment',target - p.stock,target,left('Existencia del archivo ' || coalesce(filename,''),500));
    changed := changed + 1;
  end loop;
  -- Las ventas que dejaron saldo negativo ya no requieren conciliación si el archivo lo corrigió.
  update public.sales s set reconciliation = false
    where s.reconciliation and not exists (
      select 1 from public.sale_items i join public.products x on x.id = i.product_id
      where i.sale_id = s.id and (x.stock < 0 or not x.active));
  result := jsonb_build_object('created',0,'updated',changed,'stock_updated',changed,'unchanged',unchanged,'missing',missing);
  insert into public.inventory_imports(id,filename,actor_id,summary,payload)
    values(import_id,left(filename,255),actor,result,rows);
  insert into public.audit_logs(actor_id,action,entity_id,detail) values(actor,'inventory.stock_sync',import_id,result);
  return result;
end $$;

revoke execute on function public.sync_stock(uuid,text,jsonb) from public, anon;
grant execute on function public.sync_stock(uuid,text,jsonb) to authenticated;

notify pgrst, 'reload schema';
commit;
