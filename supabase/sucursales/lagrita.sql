-- Farmacia Jauregui: esquema independiente dentro del mismo proyecto de Supabase.
-- ARCHIVO GENERADO por scripts/sucursal-sql.mjs a partir de supabase/migrations. No lo edites a mano.
-- Ejecútalo UNA sola vez en SQL Editor. No modifica el esquema public ni los datos de FarmaWorld.
-- Después agrega "lagrita" en Project Settings → Data API → Exposed schemas.
begin;

do $$ begin
  if exists (select 1 from pg_namespace where nspname in ('lagrita', 'lagrita_private')) then
    raise exception 'El esquema lagrita ya existe. Este script se ejecuta una sola vez.';
  end if;
end $$;

-- Mismos privilegios base que Supabase asigna al esquema public. Las migraciones los restringen después.
create schema lagrita;
grant usage on schema lagrita to anon, authenticated, service_role;
alter default privileges in schema lagrita grant all on tables to anon, authenticated, service_role;
alter default privileges in schema lagrita grant all on functions to anon, authenticated, service_role;
alter default privileges in schema lagrita grant all on sequences to anon, authenticated, service_role;

-- ===== 202611080001_core.sql =====
create schema if not exists lagrita_private;

create table lagrita.profiles (
  id uuid primary key references auth.users(id),
  username text unique not null check (username ~ '^[a-z0-9][a-z0-9_.-]{2,31}$'),
  role text not null check (role in ('admin', 'cashier')),
  active boolean not null default true
);

create table lagrita.settings (
  id boolean primary key default true check (id),
  pharmacy_name text not null default 'Farmacia La Grita',
  address text not null default 'La Grita, Táchira',
  phone text not null default '',
  offline_hours integer not null default 24 check (offline_hours between 1 and 72),
  rate_hours integer not null default 24 check (rate_hours between 1 and 168),
  stale_policy text not null default 'confirm' check (stale_policy in ('confirm', 'block'))
);
insert into lagrita.settings default values;

create table lagrita.products (
  id uuid primary key default gen_random_uuid(),
  code text unique not null check (code <> '' and code = upper(btrim(code))),
  barcode text unique,
  name text not null check (length(trim(name)) between 1 and 200),
  ingredient text not null default '',
  strength text not null default '',
  presentation text not null default '',
  category text not null default '',
  laboratory text not null default '',
  price numeric(14,2) not null check (price > 0),
  stock integer not null default 0,
  min_stock integer not null default 0 check (min_stock >= 0),
  batch text,
  expiration date,
  active boolean not null default true,
  updated_at timestamptz not null default now(),
  unique (id, code)
);

create table lagrita.product_prices (
  id uuid primary key default gen_random_uuid(),
  product_id uuid not null references lagrita.products(id),
  amount numeric(14,2) not null check (amount > 0),
  product_name text not null,
  sellable boolean not null,
  created_at timestamptz not null default clock_timestamp()
);
create index product_prices_latest on lagrita.product_prices(product_id, created_at desc, id desc);

create table lagrita.exchange_rates (
  id uuid primary key default gen_random_uuid(),
  ves numeric(18,6) not null check (ves > 0),
  cop numeric(18,6) not null check (cop > 0),
  note text not null default '',
  created_by uuid not null references lagrita.profiles(id),
  created_at timestamptz not null default clock_timestamp()
);

create table lagrita.customers (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references lagrita.profiles(id),
  name text not null check (length(btrim(name)) between 1 and 160),
  document text not null check (length(btrim(document)) between 1 and 40),
  phone text,
  notes text,
  unique (owner_id, document)
);

create table lagrita.sales (
  id uuid primary key,
  cashier_id uuid not null references lagrita.profiles(id),
  customer_id uuid references lagrita.customers(id),
  cashier_name text not null,
  customer_name text,
  occurred_at timestamptz not null,
  received_at timestamptz not null default clock_timestamp(),
  rate_id uuid references lagrita.exchange_rates(id),
  total numeric(18,2) not null check (total > 0),
  discount numeric(18,2) not null default 0 check (discount >= 0),
  payload jsonb not null,
  fiscal_status text not null default 'pending' check (fiscal_status in ('pending','review','transferred','void')),
  reconciliation boolean not null default false
);
create index sales_date on lagrita.sales(occurred_at desc);
create index sales_by_cashier on lagrita.sales(cashier_id, occurred_at desc);

create table lagrita.sale_items (
  sale_id uuid not null references lagrita.sales(id),
  product_id uuid not null references lagrita.products(id),
  price_id uuid not null references lagrita.product_prices(id),
  name text not null,
  quantity integer not null check (quantity between 1 and 10000),
  unit_price numeric(14,2) not null check (unit_price > 0),
  primary key (sale_id, product_id)
);

create table lagrita.payment_methods (
  code text primary key,
  label text not null,
  active boolean not null default true
);
insert into lagrita.payment_methods values
  ('cash','Efectivo',true), ('mobile','Pago móvil',true), ('transfer','Transferencia bancaria',true);

create table lagrita.sale_payments (
  sale_id uuid not null references lagrita.sales(id),
  line integer not null,
  method text not null references lagrita.payment_methods(code),
  currency text not null check (currency in ('USD','VES','COP')),
  amount numeric(18,2) not null check (amount > 0),
  change_amount numeric(18,2) not null check (change_amount >= 0 and change_amount < amount),
  rate numeric(18,6) not null check (rate > 0),
  usd numeric(18,2) not null check (usd > 0),
  primary key (sale_id, line)
);

create table lagrita.inventory_movements (
  id uuid primary key default gen_random_uuid(),
  product_id uuid not null references lagrita.products(id),
  actor_id uuid not null references lagrita.profiles(id),
  sale_id uuid references lagrita.sales(id),
  kind text not null check (kind in ('initial','entry','adjustment','sale','void')),
  delta integer not null check (delta <> 0),
  stock_after integer not null,
  note text not null default '',
  created_at timestamptz not null default clock_timestamp(),
  unique (sale_id, product_id, kind)
);
create index inventory_product_history on lagrita.inventory_movements(product_id, created_at desc);

create table lagrita.inventory_imports (
  id uuid primary key,
  filename text not null,
  actor_id uuid not null references lagrita.profiles(id),
  created_at timestamptz not null default clock_timestamp(),
  summary jsonb not null,
  payload jsonb not null
);

create table lagrita.fiscal_transfers (
  sale_id uuid primary key references lagrita.sales(id),
  invoice text unique not null check (length(trim(invoice)) > 0),
  fiscal_date date not null,
  actor_id uuid not null references lagrita.profiles(id),
  note text not null default '',
  created_at timestamptz not null default clock_timestamp()
);

create table lagrita.audit_logs (
  id bigint generated always as identity primary key,
  actor_id uuid not null references lagrita.profiles(id),
  action text not null,
  entity_id uuid,
  detail jsonb not null default '{}',
  created_at timestamptz not null default clock_timestamp()
);

create function lagrita_private.app_role() returns text
language sql stable security definer set search_path = ''
as $$ select role from lagrita.profiles where id = auth.uid() and active $$;

create function lagrita_private.require_role(admin_only boolean default false) returns uuid
language plpgsql stable security definer set search_path = ''
as $$
declare actor uuid := auth.uid(); r text := lagrita_private.app_role();
begin
  if r is null or (admin_only and r <> 'admin') then
    raise exception 'Operación no autorizada' using errcode = '42501';
  end if;
  return actor;
end $$;

revoke all on schema lagrita_private from public;
grant usage on schema lagrita_private to authenticated;
revoke execute on all functions in schema lagrita_private from public, anon, authenticated;
grant execute on function lagrita_private.app_role() to authenticated;

do $$
declare t text;
begin
  foreach t in array array[
    'profiles','settings','products','product_prices','exchange_rates','customers','sales','sale_items',
    'sale_payments','payment_methods','inventory_movements','inventory_imports','fiscal_transfers','audit_logs'
  ] loop
    execute format('alter table lagrita.%I enable row level security', t);
    execute format('revoke all on lagrita.%I from public, anon, authenticated', t);
    execute format('grant select on lagrita.%I to authenticated', t);
  end loop;
  foreach t in array array['settings','products','product_prices','exchange_rates','payment_methods'] loop
    execute format('create policy staff_read on lagrita.%I for select to authenticated using ((select lagrita_private.app_role()) is not null)', t);
  end loop;
  foreach t in array array['inventory_movements','inventory_imports','fiscal_transfers','audit_logs'] loop
    execute format('create policy admin_read on lagrita.%I for select to authenticated using ((select lagrita_private.app_role()) = ''admin'')', t);
  end loop;
  foreach t in array array['sale_items','sale_payments'] loop
    execute format('create policy related_sale on lagrita.%I for select to authenticated using (exists (select 1 from lagrita.sales s where s.id = sale_id))', t);
  end loop;
end $$;

create policy profiles_read on lagrita.profiles for select to authenticated
using ((select lagrita_private.app_role()) = 'admin' or (active and id = (select auth.uid())));
create policy customers_read on lagrita.customers for select to authenticated
using ((select lagrita_private.app_role()) = 'admin' or ((select lagrita_private.app_role()) = 'cashier' and owner_id = (select auth.uid())));
create policy sales_read on lagrita.sales for select to authenticated
using ((select lagrita_private.app_role()) = 'admin' or ((select lagrita_private.app_role()) = 'cashier' and cashier_id = (select auth.uid())));

create function lagrita.catalog() returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
begin
  perform lagrita_private.require_role();
  return jsonb_build_object(
    'products', (select coalesce(jsonb_agg(to_jsonb(p) || jsonb_build_object('price_id', pr.id) order by p.name, p.code), '[]')
      from lagrita.products p cross join lateral (
        select id from lagrita.product_prices where product_id = p.id order by created_at desc, id desc limit 1
      ) pr where p.active or lagrita_private.app_role() = 'admin'),
    'settings', (select to_jsonb(s) from lagrita.settings s),
    'rate', (select to_jsonb(r) from lagrita.exchange_rates r order by created_at desc, id desc limit 1),
    'methods', (select coalesce(jsonb_agg(to_jsonb(m) order by m.label), '[]') from lagrita.payment_methods m where m.active)
  );
end $$;

create function lagrita_private.write_product(actor uuid, data jsonb, expected timestamptz)
returns lagrita.products language plpgsql set search_path = ''
as $$
declare p lagrita.products; old lagrita.products;
begin
  perform pg_advisory_xact_lock(50422);
  select * into old from lagrita.products where code = upper(btrim(data->>'code')) for update;
  if old.updated_at is distinct from expected then
    raise exception 'El producto cambió después de la revisión: %', data->>'code';
  end if;
  if old.id is null then
    insert into lagrita.products (code, name, barcode, ingredient, strength, presentation, category, laboratory, price, stock, min_stock, batch, expiration, active)
    values (upper(btrim(data->>'code')), btrim(data->>'name'), nullif(btrim(data->>'barcode'), ''),
      coalesce(data->>'ingredient',''), coalesce(data->>'strength',''), coalesce(data->>'presentation',''),
      coalesce(data->>'category',''), coalesce(data->>'laboratory',''), (data->>'price')::numeric,
      greatest(0,coalesce((data->>'stock')::integer,0)), coalesce((data->>'min_stock')::integer,0),
      nullif(data->>'batch',''), nullif(data->>'expiration','')::date, coalesce((data->>'active')::boolean,true))
    returning * into p;
    if p.stock > 0 then
      insert into lagrita.inventory_movements(product_id,actor_id,kind,delta,stock_after)
      values(p.id,actor,'initial',p.stock,p.stock);
    end if;
  else
    if data ? 'stock' and (data->>'stock')::integer is distinct from old.stock then
      raise exception 'Las existencias de productos existentes requieren un ajuste auditado';
    end if;
    update lagrita.products set
      name = coalesce(btrim(data->>'name'), old.name),
      barcode = case when data ? 'barcode' then nullif(btrim(data->>'barcode'),'') else old.barcode end,
      ingredient = coalesce(data->>'ingredient', old.ingredient), strength = coalesce(data->>'strength',old.strength),
      presentation = coalesce(data->>'presentation', old.presentation), category = coalesce(data->>'category',old.category),
      laboratory = coalesce(data->>'laboratory',old.laboratory), price = coalesce((data->>'price')::numeric,old.price),
      min_stock = coalesce((data->>'min_stock')::integer,old.min_stock),
      batch = case when data ? 'batch' then nullif(data->>'batch','') else old.batch end,
      expiration = case when data ? 'expiration' then nullif(data->>'expiration','')::date else old.expiration end,
      active = coalesce((data->>'active')::boolean,old.active), updated_at = clock_timestamp()
    where id = old.id returning * into p;
  end if;
  if p.price is distinct from old.price or p.name is distinct from old.name or p.active is distinct from old.active then
    insert into lagrita.product_prices(product_id,amount,product_name,sellable) values(p.id,p.price,p.name,p.active);
  end if;
  insert into lagrita.audit_logs(actor_id,action,entity_id,detail)
  values(actor,'product.write',p.id,jsonb_build_object('before',to_jsonb(old),'after',to_jsonb(p)));
  return p;
end $$;
revoke execute on function lagrita_private.write_product(uuid,jsonb,timestamptz) from public, anon, authenticated;

create function lagrita.save_product(data jsonb, expected timestamptz default null)
returns uuid language plpgsql security definer set search_path = ''
as $$
begin
  return (lagrita_private.write_product(lagrita_private.require_role(true), data, expected)).id;
end $$;

create function lagrita.import_products(import_id uuid, filename text, rows jsonb)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare actor uuid := lagrita_private.require_role(true); r jsonb; previous lagrita.inventory_imports;
  expected timestamptz; created integer := 0; updated integer := 0; result jsonb;
begin
  if import_id is null or coalesce(jsonb_typeof(rows),'') <> 'array' or jsonb_array_length(rows) not between 1 and 1000 then
    raise exception 'Importa entre 1 y 1000 filas válidas por archivo';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(import_id::text,1));
  select * into previous from lagrita.inventory_imports where id = import_id;
  if found then
    if previous.actor_id <> actor or previous.payload <> rows or previous.filename <> filename then
      raise exception 'El identificador de importación ya está en uso';
    end if;
    return previous.summary;
  end if;
  for r in select value from jsonb_array_elements(rows) order by value->'data'->>'code' loop
    expected := (r->>'expected')::timestamptz;
    perform lagrita_private.write_product(actor,r->'data',expected);
    if expected is null then created := created + 1; else updated := updated + 1; end if;
  end loop;
  result := jsonb_build_object('created',created,'updated',updated);
  insert into lagrita.inventory_imports(id,filename,actor_id,summary,payload)
  values(import_id,left(filename,255),actor,result,rows);
  return result;
end $$;

create function lagrita.adjust_inventory(product uuid, delta integer, reason text)
returns integer language plpgsql security definer set search_path = ''
as $$
declare actor uuid := lagrita_private.require_role(true); balance integer;
begin
  if coalesce(delta,0) = 0 or length(coalesce(btrim(reason),'')) not between 3 and 500 then
    raise exception 'Indica una cantidad y el motivo del ajuste';
  end if;
  update lagrita.products p set stock = stock + delta, updated_at = clock_timestamp()
    where p.id = product and p.stock + delta >= 0 returning stock into balance;
  if not found then raise exception 'Producto inexistente o el ajuste deja saldo negativo'; end if;
  insert into lagrita.inventory_movements(product_id,actor_id,kind,delta,stock_after,note)
    values(product,actor,'adjustment',delta,balance,reason);
  if not exists (select 1 from lagrita.sale_items i join lagrita.products p on p.id=i.product_id
      where p.stock < 0 and i.sale_id in (select sale_id from lagrita.sale_items where product_id=product)) then
    update lagrita.sales set reconciliation=false
      where reconciliation and id in (select sale_id from lagrita.sale_items where product_id=product);
  end if;
  return balance;
end $$;

create function lagrita.set_rate(ves_per_usd numeric, cop_per_usd numeric, note text default '')
returns uuid language plpgsql security definer set search_path = ''
as $$
declare actor uuid := lagrita_private.require_role(true); rate_id uuid;
begin
  perform pg_advisory_xact_lock(50422);
  insert into lagrita.exchange_rates(ves,cop,note,created_by) values(ves_per_usd,cop_per_usd,left(note,500),actor)
    returning id into rate_id;
  insert into lagrita.audit_logs(actor_id,action,entity_id) values(actor,'rate.create',rate_id);
  return rate_id;
end $$;

create function lagrita.save_customer(data jsonb) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare actor uuid := lagrita_private.require_role(); customer uuid;
begin
  insert into lagrita.customers(owner_id,name,document,phone,notes)
    values(actor,btrim(data->>'name'),upper(btrim(data->>'document')),nullif(data->>'phone',''),nullif(data->>'notes',''))
    on conflict(owner_id,document) do update set name=excluded.name, phone=excluded.phone, notes=excluded.notes
    returning id into customer;
  return customer;
end $$;

create function lagrita.save_settings(data jsonb) returns void
language plpgsql security definer set search_path = ''
as $$
declare actor uuid := lagrita_private.require_role(true);
begin
  update lagrita.settings set pharmacy_name=left(data->>'pharmacy_name',120), address=left(data->>'address',220),
    phone=left(data->>'phone',40), offline_hours=(data->>'offline_hours')::integer,
    rate_hours=(data->>'rate_hours')::integer, stale_policy=data->>'stale_policy' where id;
  insert into lagrita.audit_logs(actor_id,action) values(actor,'settings.update');
end $$;

revoke execute on function lagrita.catalog(), lagrita.save_product(jsonb,timestamptz),
  lagrita.import_products(uuid,text,jsonb), lagrita.adjust_inventory(uuid,integer,text),
  lagrita.set_rate(numeric,numeric,text), lagrita.save_customer(jsonb), lagrita.save_settings(jsonb) from public, anon;
grant execute on function lagrita.catalog(), lagrita.save_product(jsonb,timestamptz),
  lagrita.import_products(uuid,text,jsonb), lagrita.adjust_inventory(uuid,integer,text),
  lagrita.set_rate(numeric,numeric,text), lagrita.save_customer(jsonb), lagrita.save_settings(jsonb) to authenticated;

-- ===== 202611080002_sales.sql =====
create table lagrita.device_grants (
  id uuid primary key default gen_random_uuid(),
  cashier_id uuid not null references lagrita.profiles(id),
  issued_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz not null,
  rate_hours integer not null,
  stale_policy text not null,
  methods text[] not null
);
alter table lagrita.device_grants enable row level security;
revoke all on lagrita.device_grants from public, anon, authenticated;

create function lagrita.authorize_device() returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare actor uuid := lagrita_private.require_role(); g lagrita.device_grants; s lagrita.settings;
begin
  perform pg_advisory_xact_lock(50422);
  select * into strict s from lagrita.settings;
  insert into lagrita.device_grants(cashier_id, expires_at, rate_hours, stale_policy, methods)
  values(actor,clock_timestamp() + make_interval(hours => s.offline_hours),s.rate_hours,s.stale_policy,
    array(select code from lagrita.payment_methods where active))
  returning * into g;
  return to_jsonb(g) || jsonb_build_object('catalog', lagrita.catalog());
end $$;

create function lagrita.confirm_sale(data jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  actor uuid := lagrita_private.require_role();
  sale_uuid uuid := (data->>'id')::uuid;
  previous lagrita.sales;
  g lagrita.device_grants;
  p lagrita.products;
  price lagrita.product_prices;
  fx lagrita.exchange_rates;
  line jsonb;
  sold_at timestamptz := (data->>'occurred_at')::timestamptz;
  item_id uuid;
  customer uuid := (data->>'customer_id')::uuid;
  quantity integer;
  number_of_lines integer := 0;
  total numeric := 0;
  discount_amount numeric := coalesce((data->>'discount')::numeric,0);
  paid numeric := 0;
  amount numeric;
  change_given numeric;
  applied_rate numeric;
  converted numeric;
  currency text;
  method text;
  balance integer;
  needs_reconciliation boolean := false;
begin
  if sale_uuid is null then raise exception 'Identificador de venta requerido'; end if;
  perform pg_advisory_xact_lock(hashtextextended(sale_uuid::text,2));
  select * into previous from lagrita.sales where id = sale_uuid;
  if found then
    if previous.cashier_id <> actor or previous.payload <> data then
      raise exception 'El identificador de venta ya está en uso';
    end if;
    return jsonb_build_object('id', previous.id, 'reconciliation', previous.reconciliation);
  end if;
  select * into g from lagrita.device_grants where id = (data->>'grant_id')::uuid and cashier_id = actor;
  if g.id is null or sold_at is null or sold_at < g.issued_at - interval '2 minutes'
    or sold_at > g.expires_at or sold_at > clock_timestamp() + interval '2 minutes' then
    raise exception 'La venta está fuera del período autorizado del dispositivo';
  end if;
  if coalesce(jsonb_typeof(data->'items'),'') <> 'array' or jsonb_array_length(data->'items') not between 1 and 100
    or coalesce(jsonb_typeof(data->'payments'),'') <> 'array' or jsonb_array_length(data->'payments') not between 1 and 20 then
    raise exception 'La venta requiere productos y pagos válidos';
  end if;
  if customer is not null and not exists (
    select 1 from lagrita.customers where id=customer and (owner_id=actor or lagrita_private.app_role()='admin')
  ) then raise exception 'Cliente fuera de tu alcance'; end if;
  select * into fx from lagrita.exchange_rates where created_at <= g.issued_at order by created_at desc,id desc limit 1;
  if fx.id is distinct from (data->>'rate_id')::uuid then raise exception 'Tasa distinta de la autorizada'; end if;

  for line in select value from jsonb_array_elements(data->'items') order by value->>'product_id' loop
    item_id := (line->>'product_id')::uuid;
    quantity := (line->>'quantity')::integer;
    select * into p from lagrita.products where id=item_id for update;
    select * into price from lagrita.product_prices where product_id=item_id and created_at <= g.issued_at
      order by created_at desc,id desc limit 1;
    if p.id is null or price.id is null or not price.sellable or price.id is distinct from (line->>'price_id')::uuid
      or quantity is null or quantity not between 1 and 10000 then
      raise exception 'Producto, cantidad o precio fuera del catálogo autorizado';
    end if;
    total := total + quantity * price.amount;
  end loop;

  if discount_amount < 0 or discount_amount >= total or discount_amount <> round(discount_amount,2)
    or (discount_amount > 0 and lagrita_private.app_role() <> 'admin') then raise exception 'Descuento no autorizado o inválido'; end if;
  total := total - discount_amount;
  insert into lagrita.sales(id,cashier_id,customer_id,cashier_name,customer_name,occurred_at,rate_id,total,discount,payload)
  values(sale_uuid,actor,customer,(select username from lagrita.profiles where id=actor),
    (select name from lagrita.customers where id=customer),sold_at,fx.id,total,discount_amount,data);

  for line in select value from jsonb_array_elements(data->'items') order by value->>'product_id' loop
    item_id := (line->>'product_id')::uuid;
    quantity := (line->>'quantity')::integer;
    select * into price from lagrita.product_prices where id=(line->>'price_id')::uuid;
    update lagrita.products set stock=stock-quantity, updated_at=clock_timestamp()
      where id=item_id returning * into p;
    balance := p.stock;
    needs_reconciliation := needs_reconciliation or balance < 0 or not p.active;
    insert into lagrita.sale_items(sale_id,product_id,price_id,name,quantity,unit_price)
      values(sale_uuid,item_id,price.id,price.product_name,quantity,price.amount);
    insert into lagrita.inventory_movements(product_id,actor_id,sale_id,kind,delta,stock_after)
      values(item_id,actor,sale_uuid,'sale',-quantity,balance);
  end loop;

  for line in select value from jsonb_array_elements(data->'payments') loop
    currency := line->>'currency';
    method := line->>'method';
    amount := (line->>'amount')::numeric;
    change_given := coalesce((line->>'change_amount')::numeric,0);
    applied_rate := case currency when 'USD' then 1 when 'VES' then fx.ves when 'COP' then fx.cop end;
    if applied_rate is null or amount is null or amount <= 0 or change_given < 0 or change_given >= amount
      or amount <> round(amount,case when currency='COP' then 0 else 2 end)
      or change_given <> round(change_given,case when currency='COP' then 0 else 2 end)
      or method is null or not (method = any(g.methods))
      or (method <> 'cash' and change_given <> 0) then raise exception 'Pago inválido'; end if;
    if currency <> 'USD' and sold_at - fx.created_at > make_interval(hours => g.rate_hours)
      and (g.stale_policy = 'block' or not coalesce((data->>'stale_confirmed')::boolean,false)) then
      raise exception 'La tasa guardada excede la vigencia autorizada';
    end if;
    converted := round((amount-change_given)/applied_rate,2);
    paid := paid + converted;
    number_of_lines := number_of_lines + 1;
    insert into lagrita.sale_payments(sale_id,line,method,currency,amount,change_amount,rate,usd)
      values(sale_uuid,number_of_lines,method,currency,amount,change_given,applied_rate,converted);
  end loop;
  if total <> paid then raise exception 'El pago neto debe coincidir con el total'; end if;
  update lagrita.sales set reconciliation=needs_reconciliation where id=sale_uuid;
  insert into lagrita.audit_logs(actor_id,action,entity_id,detail)
    values(actor,'sale.confirm',sale_uuid,jsonb_build_object('reconciliation',needs_reconciliation));
  return jsonb_build_object('id',sale_uuid,'reconciliation',needs_reconciliation);
end $$;

create function lagrita.set_fiscal_status(sale uuid, next_status text, invoice text default '', fiscal_date date default null, note text default '')
returns void language plpgsql security definer set search_path = ''
as $$
declare actor uuid := lagrita_private.require_role(true); s lagrita.sales; item record; balance integer;
begin
  select * into s from lagrita.sales where id=sale for update;
  if not found or s.fiscal_status in ('transferred','void') then
    raise exception 'Operación fiscal cerrada o inexistente';
  end if;
  if next_status = 'transferred' then
    insert into lagrita.fiscal_transfers(sale_id,invoice,fiscal_date,actor_id,note)
      values(sale,btrim(invoice),fiscal_date,actor,left(note,500));
  elsif next_status = 'void' then
    if length(coalesce(btrim(note),'')) < 3 then raise exception 'Indica el motivo de anulación'; end if;
    for item in select * from lagrita.sale_items where sale_id=sale order by product_id loop
      update lagrita.products set stock=stock+item.quantity, updated_at=clock_timestamp()
        where id=item.product_id returning stock into balance;
      insert into lagrita.inventory_movements(product_id,actor_id,sale_id,kind,delta,stock_after,note)
        values(item.product_id,actor,sale,'void',item.quantity,balance,left(note,500));
    end loop;
  elsif next_status <> 'review' then
    raise exception 'Transición fiscal inválida';
  end if;
  update lagrita.sales set fiscal_status=next_status, reconciliation=case when next_status='void' then false else reconciliation end
    where id=sale;
  insert into lagrita.audit_logs(actor_id,action,entity_id,detail)
    values(actor,'fiscal.' || next_status,sale,jsonb_build_object('note',left(note,500)));
end $$;

revoke execute on function lagrita.authorize_device(), lagrita.confirm_sale(jsonb),
  lagrita.set_fiscal_status(uuid,text,text,date,text) from public, anon;
grant execute on function lagrita.authorize_device(), lagrita.confirm_sale(jsonb),
  lagrita.set_fiscal_status(uuid,text,text,date,text) to authenticated;

-- ===== 202611080003_admin.sql =====
create function lagrita.manage_profile(profile uuid, new_role text, enabled boolean)
returns void language plpgsql security definer set search_path = ''
as $$
declare actor uuid := lagrita_private.require_role(true);
begin
  if profile is null or profile=actor then raise exception 'Gestiona esta cuenta desde otra cuenta administradora'; end if;
  update lagrita.profiles set role=new_role,active=enabled where id=profile;
  if not found then raise exception 'Usuario no encontrado'; end if;
  insert into lagrita.audit_logs(actor_id,action,entity_id,detail)
  values(actor,'profile.update',profile,jsonb_build_object('role',new_role,'active',enabled));
end $$;

create function lagrita.save_payment_method(method_code text, method_label text, enabled boolean)
returns void language plpgsql security definer set search_path = ''
as $$
declare actor uuid := lagrita_private.require_role(true);
begin
  if method_code !~ '^[a-z][a-z0-9_-]{1,31}$' or length(btrim(method_label)) not between 1 and 80 then
    raise exception 'Código o nombre del método inválido';
  end if;
  if method_code='cash' and not enabled then raise exception 'Conserva el método de efectivo activo'; end if;
  perform pg_advisory_xact_lock(50422);
  insert into lagrita.payment_methods(code,label,active) values(method_code,btrim(method_label),enabled)
    on conflict(code) do update set label=excluded.label,active=excluded.active;
  insert into lagrita.audit_logs(actor_id,action,detail)
    values(actor,'payment_method.update',jsonb_build_object('code',method_code,'active',enabled));
end $$;

revoke execute on function lagrita.manage_profile(uuid,text,boolean),lagrita.save_payment_method(text,text,boolean) from public, anon;
grant execute on function lagrita.manage_profile(uuid,text,boolean),lagrita.save_payment_method(text,text,boolean) to authenticated;

-- ===== 202611080004_fiscal_lock_order.sql =====
create or replace function lagrita.set_fiscal_status(sale uuid, next_status text, invoice text default '', fiscal_date date default null, note text default '')
returns void language plpgsql security definer set search_path = ''
as $$
declare actor uuid := lagrita_private.require_role(true); s lagrita.sales; item record; balance integer;
begin
  if next_status = 'void' then
    -- Match inventory adjustments and sales: lock products in ID order before locking the sale.
    perform p.id
    from lagrita.sale_items i
    join lagrita.products p on p.id = i.product_id
    where i.sale_id = sale
    order by p.id
    for update of p;
  end if;

  select * into s from lagrita.sales where id=sale for update;
  if not found or s.fiscal_status in ('transferred','void') then
    raise exception 'Operación fiscal cerrada o inexistente';
  end if;
  if next_status = 'transferred' then
    insert into lagrita.fiscal_transfers(sale_id,invoice,fiscal_date,actor_id,note)
      values(sale,btrim(invoice),fiscal_date,actor,left(note,500));
  elsif next_status = 'void' then
    if length(coalesce(btrim(note),'')) < 3 then raise exception 'Indica el motivo de anulación'; end if;
    for item in select * from lagrita.sale_items where sale_id=sale order by product_id loop
      update lagrita.products set stock=stock+item.quantity, updated_at=clock_timestamp()
        where id=item.product_id returning stock into balance;
      insert into lagrita.inventory_movements(product_id,actor_id,sale_id,kind,delta,stock_after,note)
        values(item.product_id,actor,sale,'void',item.quantity,balance,left(note,500));
    end loop;
  elsif next_status <> 'review' then
    raise exception 'Transición fiscal inválida';
  end if;
  update lagrita.sales set fiscal_status=next_status, reconciliation=case when next_status='void' then false else reconciliation end
    where id=sale;
  insert into lagrita.audit_logs(actor_id,action,entity_id,detail)
    values(actor,'fiscal.' || next_status,sale,jsonb_build_object('note',left(note,500)));
end $$;

-- ===== 202611090005_precio_pendiente.sql =====
alter table lagrita.products alter column price drop not null;
alter table lagrita.products drop constraint if exists products_active_requires_price;
alter table lagrita.products add constraint products_active_requires_price check (price is not null or not active);

create or replace function lagrita.catalog() returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
begin
  perform lagrita_private.require_role();
  return jsonb_build_object(
    'products', (select coalesce(jsonb_agg(to_jsonb(p) || jsonb_build_object('price_id', pr.id) order by p.name, p.code), '[]')
      from lagrita.products p left join lateral (
        select id from lagrita.product_prices where product_id = p.id order by created_at desc, id desc limit 1
      ) pr on true where (p.active and p.price is not null and pr.id is not null) or lagrita_private.app_role() = 'admin'),
    'settings', (select to_jsonb(s) from lagrita.settings s),
    'rate', (select to_jsonb(r) from lagrita.exchange_rates r order by created_at desc, id desc limit 1),
    'methods', (select coalesce(jsonb_agg(to_jsonb(m) order by m.label), '[]') from lagrita.payment_methods m where m.active)
  );
end $$;

create or replace function lagrita_private.write_product(actor uuid, data jsonb, expected timestamptz)
returns lagrita.products language plpgsql set search_path = ''
as $$
declare p lagrita.products; old lagrita.products;
begin
  perform pg_advisory_xact_lock(50422);
  select * into old from lagrita.products where code = upper(btrim(data->>'code')) for update;
  if old.updated_at is distinct from expected then
    raise exception 'El producto cambió después de la revisión: %', data->>'code';
  end if;
  if old.id is null then
    insert into lagrita.products (code, name, barcode, ingredient, strength, presentation, category, laboratory, price, stock, min_stock, batch, expiration, active)
    values (upper(btrim(data->>'code')), btrim(data->>'name'), nullif(btrim(data->>'barcode'), ''),
      coalesce(data->>'ingredient',''), coalesce(data->>'strength',''), coalesce(data->>'presentation',''),
      coalesce(data->>'category',''), coalesce(data->>'laboratory',''), (data->>'price')::numeric,
      greatest(0,coalesce((data->>'stock')::integer,0)), coalesce((data->>'min_stock')::integer,0),
      nullif(data->>'batch',''), nullif(data->>'expiration','')::date, ((data->>'price') is not null and coalesce((data->>'active')::boolean,true)))
    returning * into p;
    if p.stock > 0 then
      insert into lagrita.inventory_movements(product_id,actor_id,kind,delta,stock_after)
      values(p.id,actor,'initial',p.stock,p.stock);
    end if;
  else
    if data ? 'stock' and (data->>'stock')::integer is distinct from old.stock then
      raise exception 'Las existencias de productos existentes requieren un ajuste auditado';
    end if;
    update lagrita.products set
      name = coalesce(btrim(data->>'name'), old.name),
      barcode = case when data ? 'barcode' then nullif(btrim(data->>'barcode'),'') else old.barcode end,
      ingredient = coalesce(data->>'ingredient', old.ingredient), strength = coalesce(data->>'strength',old.strength),
      presentation = coalesce(data->>'presentation', old.presentation), category = coalesce(data->>'category',old.category),
      laboratory = coalesce(data->>'laboratory',old.laboratory), price = coalesce((data->>'price')::numeric,old.price),
      min_stock = coalesce((data->>'min_stock')::integer,old.min_stock),
      batch = case when data ? 'batch' then nullif(data->>'batch','') else old.batch end,
      expiration = case when data ? 'expiration' then nullif(data->>'expiration','')::date else old.expiration end,
      active = coalesce((data->>'price')::numeric, old.price) is not null and coalesce((data->>'active')::boolean,old.active), updated_at = clock_timestamp()
    where id = old.id returning * into p;
  end if;
  if p.price is not null and (p.price is distinct from old.price or p.name is distinct from old.name or p.active is distinct from old.active) then
    insert into lagrita.product_prices(product_id,amount,product_name,sellable) values(p.id,p.price,p.name,p.active);
  end if;
  insert into lagrita.audit_logs(actor_id,action,entity_id,detail)
  values(actor,'product.write',p.id,jsonb_build_object('before',to_jsonb(old),'after',to_jsonb(p)));
  return p;
end $$;

-- ===== 202611100006_cajas.sql =====
alter table lagrita.profiles
  add column register_no smallint unique check (register_no is null or (register_no between 1 and 3 and role = 'cashier'));
alter table lagrita.sales
  add column register_no smallint check (register_no between 1 and 3);

create index sales_register_day on lagrita.sales(register_no, occurred_at) where register_no is not null;

create table lagrita.register_closures (
  register_no smallint not null check (register_no between 1 and 3),
  business_day date not null,
  revision integer not null check (revision > 0),
  closed_at timestamptz not null default clock_timestamp(),
  closed_by uuid not null references lagrita.profiles(id),
  cashier_name text not null,
  summary jsonb not null,
  primary key (register_no, business_day, revision)
);
alter table lagrita.register_closures enable row level security;
revoke all on lagrita.register_closures from public, anon, authenticated;

create function lagrita_private.assign_sale_register() returns trigger
language plpgsql set search_path = ''
as $$
begin
  select register_no into new.register_no from lagrita.profiles where id = new.cashier_id;
  if new.register_no is not null then
    perform pg_advisory_xact_lock(50423, new.register_no::integer);
  end if;
  return new;
end $$;

create trigger assign_sale_register before insert on lagrita.sales
for each row execute function lagrita_private.assign_sale_register();

create function lagrita_private.lock_register_void() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if new.register_no is not null and new.fiscal_status = 'void' and old.fiscal_status <> 'void' then
    perform pg_advisory_xact_lock(50423, new.register_no::integer);
  end if;
  return new;
end $$;

create trigger lock_register_void before update of fiscal_status on lagrita.sales
for each row execute function lagrita_private.lock_register_void();

create function lagrita_private.register_summary(box integer, report_day date)
returns jsonb language sql stable set search_path = ''
as $$
  with sales_day as (
    select s.id, s.total, s.discount, s.rate_id
    from lagrita.sales s
    where s.register_no = box
      and s.occurred_at >= (report_day::timestamp at time zone 'America/Caracas')
      and s.occurred_at < ((report_day + 1)::timestamp at time zone 'America/Caracas')
      and s.fiscal_status <> 'void'
  ), totals as (
    select count(*) as sales, coalesce(sum(s.total), 0) as usd,
           sum(round(s.total * r.ves, 2)) as ves, sum(round(s.total * r.cop)) as cop,
           count(*) filter (where r.id is null) as without_rate,
           coalesce(sum(s.discount), 0) as discounts,
           coalesce(jsonb_agg(s.id order by s.id), '[]') as sale_ids
    from sales_day s left join lagrita.exchange_rates r on r.id = s.rate_id
  ), products as (
    select i.product_id, i.name, sum(i.quantity) as units, sum(i.quantity * i.unit_price) as subtotal
    from sales_day s join lagrita.sale_items i on i.sale_id = s.id
    group by i.product_id, i.name
  ), payments as (
    select p.currency, p.method, sum(p.amount - p.change_amount) as net
    from sales_day s join lagrita.sale_payments p on p.sale_id = s.id
    group by p.currency, p.method
  )
  select jsonb_build_object(
    'sales', t.sales, 'usd', t.usd,
    'ves', case when t.without_rate = 0 then coalesce(t.ves, 0) end,
    'cop', case when t.without_rate = 0 then coalesce(t.cop, 0) end,
    'without_rate', t.without_rate, 'discounts', t.discounts, 'sale_ids', t.sale_ids,
    'units', coalesce((select sum(p.units) from products p), 0),
    'products', coalesce((select jsonb_agg(to_jsonb(p) order by p.name, p.product_id) from products p), '[]'),
    'payments', coalesce((select jsonb_agg(to_jsonb(p) order by p.currency, p.method) from payments p), '[]')
  ) from totals t;
$$;

create function lagrita.register_day(report_day date)
returns jsonb language plpgsql stable security definer set search_path = ''
as $$
declare
  actor uuid := lagrita_private.require_role();
  admin boolean := lagrita_private.app_role() = 'admin';
begin
  if report_day is null or report_day > (current_timestamp at time zone 'America/Caracas')::date then
    raise exception 'Selecciona una fecha válida de cierre';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'register_no', b.no, 'username', p.username, 'summary', s.summary - 'sale_ids',
      'closure', case when c.revision is not null then jsonb_build_object(
        'revision', c.revision, 'closed_at', c.closed_at, 'cashier_name', c.cashier_name,
        'summary', c.summary - 'sale_ids'
      ) end,
      'changed', c.revision is not null and c.summary <> s.summary
    ) order by b.no)
    from generate_series(1, 3) as b(no)
    left join lagrita.profiles p on p.register_no = b.no and p.active
    cross join lateral (select lagrita_private.register_summary(b.no, report_day) as summary) s
    left join lateral (
      select revision, closed_at, cashier_name, summary
      from lagrita.register_closures c
      where c.register_no = b.no and c.business_day = report_day
      order by revision desc limit 1
    ) c on true
    where admin or p.id = actor
  ), '[]'::jsonb);
end $$;

create function lagrita.close_register(report_day date)
returns integer language plpgsql security definer set search_path = ''
as $$
declare
  actor uuid := lagrita_private.require_role();
  box smallint;
  operator_name text;
  previous lagrita.register_closures;
  snapshot jsonb;
begin
  if report_day is null or report_day > (current_timestamp at time zone 'America/Caracas')::date then
    raise exception 'Selecciona una fecha válida de cierre';
  end if;
  select p.register_no, p.username into box, operator_name
  from lagrita.profiles p where p.id = actor and p.active and p.role = 'cashier';
  if box is null then raise exception 'Tu usuario debe tener una caja asignada'; end if;
  perform pg_advisory_xact_lock(50423, box::integer);
  snapshot := lagrita_private.register_summary(box, report_day);
  select * into previous from lagrita.register_closures c
  where c.register_no = box and c.business_day = report_day
  order by revision desc limit 1;
  if previous.revision is not null and previous.summary = snapshot then
    return previous.revision;
  end if;
  insert into lagrita.register_closures(register_no,business_day,revision,closed_by,cashier_name,summary)
  values(box,report_day,coalesce(previous.revision,0) + 1,actor,operator_name,snapshot)
  returning revision into previous.revision;
  return previous.revision;
end $$;

revoke execute on function lagrita_private.assign_sale_register(), lagrita_private.lock_register_void(), lagrita_private.register_summary(integer,date)
  from public, anon, authenticated;
revoke execute on function lagrita.register_day(date), lagrita.close_register(date) from public, anon;
grant execute on function lagrita.register_day(date), lagrita.close_register(date) to authenticated;

-- ===== 202611110007_turnos.sql =====
-- 007: turnos por caja, varios cierres y jornadas nocturnas.
-- Ejecutar después de 006. No modifica productos, precios ni existencias.

create table lagrita.register_shifts (
  id uuid primary key,
  register_no smallint not null check (register_no between 1 and 3),
  cashier_id uuid not null references lagrita.profiles(id),
  cashier_name text not null,
  started_at timestamptz not null default clock_timestamp(),
  business_day date not null default (clock_timestamp() at time zone 'America/Caracas')::date,
  ended_at timestamptz,
  check (ended_at is null or ended_at >= started_at)
);
create unique index register_one_open_shift on lagrita.register_shifts(register_no) where ended_at is null;
create index register_shift_day on lagrita.register_shifts(business_day, register_no);
create table lagrita.shift_closures (
  shift_id uuid not null references lagrita.register_shifts(id),
  revision integer not null check (revision > 0),
  closed_at timestamptz not null default clock_timestamp(),
  summary jsonb not null,
  primary key (shift_id, revision)
);
alter table lagrita.register_shifts enable row level security;
alter table lagrita.shift_closures enable row level security;
revoke all on lagrita.register_shifts, lagrita.shift_closures from public, anon, authenticated;
alter table lagrita.sales add column shift_id uuid references lagrita.register_shifts(id);
create index sales_shift on lagrita.sales(shift_id) where shift_id is not null;
alter table lagrita.device_grants add column shift_id uuid references lagrita.register_shifts(id),
  add column shift_required boolean not null default false;

create function lagrita.open_register_shift(request_id uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare actor uuid := lagrita_private.require_role(); p lagrita.profiles; previous lagrita.register_shifts;
begin
  select * into p from lagrita.profiles where id = actor;
  if p.role <> 'cashier' or p.register_no is null then raise exception 'Tu usuario debe tener una caja asignada'; end if;
  if request_id is null then raise exception 'Falta identificar el turno'; end if;
  perform pg_advisory_xact_lock(50423,p.register_no::integer);
  select * into previous from lagrita.register_shifts where id = request_id;
  if previous.id is not null then
    if previous.cashier_id <> actor then raise exception 'Turno no autorizado'; end if;
    return previous.id;
  end if;
  select * into previous from lagrita.register_shifts where register_no = p.register_no and ended_at is null;
  if previous.id is not null then
    if previous.cashier_id <> actor then raise exception 'La caja tiene un turno abierto de otra cajera'; end if;
    return previous.id;
  end if;
  insert into lagrita.register_shifts(id,register_no,cashier_id,cashier_name)
    values(request_id,p.register_no,actor,p.username);
  return request_id;
end $$;

create or replace function lagrita.authorize_device() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare actor uuid := lagrita_private.require_role(); g lagrita.device_grants; s lagrita.settings; box smallint; turn uuid;
begin
  perform pg_advisory_xact_lock(50422);
  select register_no into box from lagrita.profiles where id = actor;
  if box is not null then
    perform pg_advisory_xact_lock(50423,box::integer);
    select id into turn from lagrita.register_shifts where register_no = box and cashier_id = actor and ended_at is null;
  end if;
  select * into strict s from lagrita.settings;
  insert into lagrita.device_grants(cashier_id,expires_at,rate_hours,stale_policy,methods,shift_id,shift_required)
  values(actor,clock_timestamp() + make_interval(hours => s.offline_hours),s.rate_hours,s.stale_policy,
    array(select code from lagrita.payment_methods where active),turn,box is not null) returning * into g;
  return to_jsonb(g) || jsonb_build_object('catalog',lagrita.catalog());
end $$;

create or replace function lagrita_private.assign_sale_register() returns trigger
language plpgsql set search_path = '' as $$
declare g lagrita.device_grants; turn lagrita.register_shifts;
begin
  select register_no into new.register_no from lagrita.profiles where id = new.cashier_id;
  if new.register_no is null then return new; end if;
  perform pg_advisory_xact_lock(50423,new.register_no::integer);
  select * into g from lagrita.device_grants where id = (new.payload->>'grant_id')::uuid;
  if g.shift_required then
    if g.shift_id is null then raise exception 'Inicia un turno y actualiza el dispositivo antes de vender'; end if;
    select * into turn from lagrita.register_shifts where id = g.shift_id;
    if turn.cashier_id <> new.cashier_id or turn.register_no <> new.register_no
      or new.occurred_at < turn.started_at or (turn.ended_at is not null and new.occurred_at >= turn.ended_at) then
      raise exception 'La venta está fuera del turno autorizado. Actualiza el dispositivo';
    end if;
    new.shift_id := turn.id;
  else
    select * into turn from lagrita.register_shifts s where s.cashier_id = new.cashier_id
      and s.register_no = new.register_no and new.occurred_at >= s.started_at
      and (s.ended_at is null or new.occurred_at < s.ended_at) order by s.started_at desc limit 1;
    if turn.id is not null then new.shift_id := turn.id;
    elsif exists (select 1 from lagrita.register_shifts s where s.cashier_id = new.cashier_id and s.started_at <= new.occurred_at) then
      raise exception 'Inicia un turno y actualiza el dispositivo antes de vender';
    end if;
  end if;
  -- Las autorizaciones anteriores a 007 conservan sus ventas sin turno.
  return new;
end $$;

create function lagrita_private.shift_summary(shift uuid)
returns jsonb language sql stable set search_path = ''
as $$
  with sales_day as (
    select s.id, s.total, s.discount, s.rate_id
    from lagrita.sales s
    where s.shift_id = shift
      and s.fiscal_status <> 'void'
  ), totals as (
    select count(*) as sales, coalesce(sum(s.total), 0) as usd,
           sum(round(s.total * r.ves, 2)) as ves, sum(round(s.total * r.cop)) as cop,
           count(*) filter (where r.id is null) as without_rate,
           coalesce(sum(s.discount), 0) as discounts,
           coalesce(jsonb_agg(s.id order by s.id), '[]') as sale_ids
    from sales_day s left join lagrita.exchange_rates r on r.id = s.rate_id
  ), products as (
    select i.product_id, i.name, sum(i.quantity) as units, sum(i.quantity * i.unit_price) as subtotal
    from sales_day s join lagrita.sale_items i on i.sale_id = s.id
    group by i.product_id, i.name
  ), payments as (
    select p.currency, p.method, sum(p.amount - p.change_amount) as net
    from sales_day s join lagrita.sale_payments p on p.sale_id = s.id
    group by p.currency, p.method
  )
  select jsonb_build_object(
    'sales', t.sales, 'usd', t.usd,
    'ves', case when t.without_rate = 0 then coalesce(t.ves, 0) end,
    'cop', case when t.without_rate = 0 then coalesce(t.cop, 0) end,
    'without_rate', t.without_rate, 'discounts', t.discounts, 'sale_ids', t.sale_ids,
    'units', coalesce((select sum(p.units) from products p), 0),
    'products', coalesce((select jsonb_agg(to_jsonb(p) order by p.name, p.product_id) from products p), '[]'),
    'payments', coalesce((select jsonb_agg(to_jsonb(p) order by p.currency, p.method) from payments p), '[]')
  ) from totals t;
$$;


create function lagrita.close_register_shift(shift uuid) returns integer
language plpgsql security definer set search_path = '' as $$
declare actor uuid := lagrita_private.require_role(); turn lagrita.register_shifts; previous lagrita.shift_closures; snapshot jsonb;
begin
  select * into turn from lagrita.register_shifts where id = shift and cashier_id = actor;
  if turn.id is null or lagrita_private.app_role() <> 'cashier' then raise exception 'Turno no autorizado'; end if;
  perform pg_advisory_xact_lock(50423,turn.register_no::integer);
  update lagrita.register_shifts set ended_at = coalesce(ended_at,clock_timestamp()) where id = shift;
  snapshot := lagrita_private.shift_summary(shift);
  select * into previous from lagrita.shift_closures where shift_id = shift order by revision desc limit 1;
  if previous.revision is not null and previous.summary = snapshot then return previous.revision; end if;
  insert into lagrita.shift_closures(shift_id,revision,summary) values(shift,coalesce(previous.revision,0)+1,snapshot)
    returning revision into previous.revision;
  return previous.revision;
end $$;

create function lagrita.register_shift_day(report_day date) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare actor uuid := lagrita_private.require_role(); admin boolean := lagrita_private.app_role() = 'admin';
begin
  if report_day is null or report_day > (current_timestamp at time zone 'America/Caracas')::date then
    raise exception 'Selecciona una fecha válida';
  end if;
  return coalesce((select jsonb_agg(to_jsonb(t) order by t.register_no,t.started_at) from (
    select s.id,s.register_no,s.cashier_name,s.business_day,s.started_at,s.ended_at,
      lagrita_private.shift_summary(s.id) - 'sale_ids' as summary,
      case when c.revision is not null then jsonb_build_object('revision',c.revision,'closed_at',c.closed_at,'summary',c.summary - 'sale_ids') end as closure,
      c.revision is not null and c.summary <> lagrita_private.shift_summary(s.id) as changed
    from lagrita.register_shifts s
    left join lateral (select * from lagrita.shift_closures where shift_id = s.id order by revision desc limit 1) c on true
    where (admin or s.cashier_id = actor) and (s.business_day = report_day or s.ended_at is null)
  ) t), '[]'::jsonb);
end $$;
revoke execute on function lagrita_private.shift_summary(uuid) from public,anon,authenticated;
revoke execute on function lagrita.open_register_shift(uuid), lagrita.close_register_shift(uuid),lagrita.register_shift_day(date) from public,anon;
grant execute on function lagrita.open_register_shift(uuid), lagrita.close_register_shift(uuid),lagrita.register_shift_day(date) to authenticated;
-- El historial por fecha anterior a 007 se mantiene disponible; desde ahora se cierra por turno.
create or replace function lagrita.close_register(report_day date) returns integer
language plpgsql security definer set search_path = '' as $$
begin
  perform lagrita_private.require_role();
  raise exception 'Actualiza la aplicación y utiliza Cerrar turno';
end $$;
notify pgrst, 'reload schema';

-- ===== 202611140008_catalogo_sin_stock.sql =====
-- 008: catálogo de productos y precios, sin control de stock.
-- Aplicar UNA VEZ después de 007 y de sincronizar todos los dispositivos.
-- Conserva productos, precios, usuarios, clientes, comprobantes y cierres.
-- Guarda las cantidades anteriores en un respaldo privado antes de ponerlas en cero.

alter table lagrita.settings add column stock_tracking boolean not null default true;
lock table lagrita.products in share row exclusive mode;
create table lagrita_private.stock_before_catalog_mode (
  product_id uuid primary key,
  stock integer not null,
  min_stock integer not null,
  captured_at timestamptz not null default clock_timestamp()
);
alter table lagrita_private.stock_before_catalog_mode enable row level security;
revoke all on lagrita_private.stock_before_catalog_mode from public,anon,authenticated;
insert into lagrita_private.stock_before_catalog_mode(product_id,stock,min_stock)
  select id,stock,min_stock from lagrita.products;
update lagrita.settings set stock_tracking=false;
update lagrita.products set stock=0,min_stock=0,updated_at=clock_timestamp();
insert into lagrita.audit_logs(actor_id,action,detail)
  select id,'inventory.catalog_mode',jsonb_build_object('stock_tracking',false,'products',(select count(*) from lagrita.products))
  from lagrita.profiles where role='admin' and active order by id limit 1;

create function lagrita_private.keep_catalog_without_stock() returns trigger
language plpgsql set search_path = '' as $$
begin
  if not (select stock_tracking from lagrita.settings) then
    new.stock := 0;
    new.min_stock := 0;
  end if;
  return new;
end $$;
revoke execute on function lagrita_private.keep_catalog_without_stock() from public,anon,authenticated;
create trigger keep_catalog_without_stock before insert or update of stock,min_stock on lagrita.products
  for each row execute function lagrita_private.keep_catalog_without_stock();

create or replace function lagrita.confirm_sale(data jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  actor uuid := lagrita_private.require_role();
  sale_uuid uuid := (data->>'id')::uuid;
  previous lagrita.sales;
  g lagrita.device_grants;
  p lagrita.products;
  price lagrita.product_prices;
  fx lagrita.exchange_rates;
  line jsonb;
  sold_at timestamptz := (data->>'occurred_at')::timestamptz;
  item_id uuid;
  customer uuid := (data->>'customer_id')::uuid;
  quantity integer;
  number_of_lines integer := 0;
  total numeric := 0;
  discount_amount numeric := coalesce((data->>'discount')::numeric,0);
  paid numeric := 0;
  amount numeric;
  change_given numeric;
  applied_rate numeric;
  converted numeric;
  currency text;
  method text;
  balance integer;
  needs_reconciliation boolean := false;
  tracks_stock boolean;
begin
  select stock_tracking into tracks_stock from lagrita.settings;
  if sale_uuid is null then raise exception 'Identificador de venta requerido'; end if;
  perform pg_advisory_xact_lock(hashtextextended(sale_uuid::text,2));
  select * into previous from lagrita.sales where id = sale_uuid;
  if found then
    if previous.cashier_id <> actor or previous.payload <> data then
      raise exception 'El identificador de venta ya está en uso';
    end if;
    return jsonb_build_object('id', previous.id, 'reconciliation', previous.reconciliation);
  end if;
  select * into g from lagrita.device_grants where id = (data->>'grant_id')::uuid and cashier_id = actor;
  if g.id is null or sold_at is null or sold_at < g.issued_at - interval '2 minutes'
    or sold_at > g.expires_at or sold_at > clock_timestamp() + interval '2 minutes' then
    raise exception 'La venta está fuera del período autorizado del dispositivo';
  end if;
  if coalesce(jsonb_typeof(data->'items'),'') <> 'array' or jsonb_array_length(data->'items') not between 1 and 100
    or coalesce(jsonb_typeof(data->'payments'),'') <> 'array' or jsonb_array_length(data->'payments') not between 1 and 20 then
    raise exception 'La venta requiere productos y pagos válidos';
  end if;
  if customer is not null and not exists (
    select 1 from lagrita.customers where id=customer and (owner_id=actor or lagrita_private.app_role()='admin')
  ) then raise exception 'Cliente fuera de tu alcance'; end if;
  select * into fx from lagrita.exchange_rates where created_at <= g.issued_at order by created_at desc,id desc limit 1;
  if fx.id is distinct from (data->>'rate_id')::uuid then raise exception 'Tasa distinta de la autorizada'; end if;

  for line in select value from jsonb_array_elements(data->'items') order by value->>'product_id' loop
    item_id := (line->>'product_id')::uuid;
    quantity := (line->>'quantity')::integer;
    select * into p from lagrita.products where id=item_id for update;
    select * into price from lagrita.product_prices where product_id=item_id and created_at <= g.issued_at
      order by created_at desc,id desc limit 1;
    if p.id is null or price.id is null or not price.sellable or price.id is distinct from (line->>'price_id')::uuid
      or quantity is null or quantity not between 1 and 10000 then
      raise exception 'Producto, cantidad o precio fuera del catálogo autorizado';
    end if;
    total := total + quantity * price.amount;
  end loop;

  if discount_amount < 0 or discount_amount >= total or discount_amount <> round(discount_amount,2)
    or (discount_amount > 0 and lagrita_private.app_role() <> 'admin') then raise exception 'Descuento no autorizado o inválido'; end if;
  total := total - discount_amount;
  insert into lagrita.sales(id,cashier_id,customer_id,cashier_name,customer_name,occurred_at,rate_id,total,discount,payload)
  values(sale_uuid,actor,customer,(select username from lagrita.profiles where id=actor),
    (select name from lagrita.customers where id=customer),sold_at,fx.id,total,discount_amount,data);

  for line in select value from jsonb_array_elements(data->'items') order by value->>'product_id' loop
    item_id := (line->>'product_id')::uuid;
    quantity := (line->>'quantity')::integer;
    select * into price from lagrita.product_prices where id=(line->>'price_id')::uuid;
    if tracks_stock then
      update lagrita.products set stock=stock-quantity, updated_at=clock_timestamp()
        where id=item_id returning * into p;
      balance := p.stock;
      needs_reconciliation := needs_reconciliation or balance < 0 or not p.active;
    end if;
    insert into lagrita.sale_items(sale_id,product_id,price_id,name,quantity,unit_price)
      values(sale_uuid,item_id,price.id,price.product_name,quantity,price.amount);
    if tracks_stock then
      insert into lagrita.inventory_movements(product_id,actor_id,sale_id,kind,delta,stock_after)
        values(item_id,actor,sale_uuid,'sale',-quantity,balance);
    end if;
  end loop;

  for line in select value from jsonb_array_elements(data->'payments') loop
    currency := line->>'currency';
    method := line->>'method';
    amount := (line->>'amount')::numeric;
    change_given := coalesce((line->>'change_amount')::numeric,0);
    applied_rate := case currency when 'USD' then 1 when 'VES' then fx.ves when 'COP' then fx.cop end;
    if applied_rate is null or amount is null or amount <= 0 or change_given < 0 or change_given >= amount
      or amount <> round(amount,case when currency='COP' then 0 else 2 end)
      or change_given <> round(change_given,case when currency='COP' then 0 else 2 end)
      or method is null or not (method = any(g.methods))
      or (method <> 'cash' and change_given <> 0) then raise exception 'Pago inválido'; end if;
    if currency <> 'USD' and sold_at - fx.created_at > make_interval(hours => g.rate_hours)
      and (g.stale_policy = 'block' or not coalesce((data->>'stale_confirmed')::boolean,false)) then
      raise exception 'La tasa guardada excede la vigencia autorizada';
    end if;
    converted := round((amount-change_given)/applied_rate,2);
    paid := paid + converted;
    number_of_lines := number_of_lines + 1;
    insert into lagrita.sale_payments(sale_id,line,method,currency,amount,change_amount,rate,usd)
      values(sale_uuid,number_of_lines,method,currency,amount,change_given,applied_rate,converted);
  end loop;
  if total <> paid then raise exception 'El pago neto debe coincidir con el total'; end if;
  update lagrita.sales set reconciliation=needs_reconciliation where id=sale_uuid;
  insert into lagrita.audit_logs(actor_id,action,entity_id,detail)
    values(actor,'sale.confirm',sale_uuid,jsonb_build_object('reconciliation',needs_reconciliation));
  return jsonb_build_object('id',sale_uuid,'reconciliation',needs_reconciliation);
end $$;


create or replace function lagrita.set_fiscal_status(sale uuid, next_status text, invoice text default '', fiscal_date date default null, note text default '')
returns void language plpgsql security definer set search_path = ''
as $$
declare actor uuid := lagrita_private.require_role(true); s lagrita.sales; item record; balance integer; tracks_stock boolean;
begin
  select stock_tracking into tracks_stock from lagrita.settings;
  if next_status = 'void' and tracks_stock then
    -- Match inventory adjustments and sales: lock products in ID order before locking the sale.
    perform p.id
    from lagrita.sale_items i
    join lagrita.products p on p.id = i.product_id
    where i.sale_id = sale
    order by p.id
    for update of p;
  end if;

  select * into s from lagrita.sales where id=sale for update;
  if not found or s.fiscal_status in ('transferred','void') then
    raise exception 'Operación fiscal cerrada o inexistente';
  end if;
  if next_status = 'transferred' then
    insert into lagrita.fiscal_transfers(sale_id,invoice,fiscal_date,actor_id,note)
      values(sale,btrim(invoice),fiscal_date,actor,left(note,500));
  elsif next_status = 'void' then
    if length(coalesce(btrim(note),'')) < 3 then raise exception 'Indica el motivo de anulación'; end if;
    if tracks_stock then
    for item in select * from lagrita.sale_items where sale_id=sale order by product_id loop
      update lagrita.products set stock=stock+item.quantity, updated_at=clock_timestamp()
        where id=item.product_id returning stock into balance;
      insert into lagrita.inventory_movements(product_id,actor_id,sale_id,kind,delta,stock_after,note)
        values(item.product_id,actor,sale,'void',item.quantity,balance,left(note,500));
    end loop;
    end if;
  elsif next_status <> 'review' then
    raise exception 'Transición fiscal inválida';
  end if;
  update lagrita.sales set fiscal_status=next_status, reconciliation=case when next_status='void' then false else reconciliation end
    where id=sale;
  insert into lagrita.audit_logs(actor_id,action,entity_id,detail)
    values(actor,'fiscal.' || next_status,sale,jsonb_build_object('note',left(note,500)));
end $$;

create or replace function lagrita.adjust_inventory(product uuid, delta integer, reason text)
returns integer language plpgsql security definer set search_path = ''
as $$
declare actor uuid := lagrita_private.require_role(true); balance integer;
begin
  if not (select stock_tracking from lagrita.settings) then raise exception 'El catálogo funciona sin control de existencias'; end if;
  if coalesce(delta,0) = 0 or length(coalesce(btrim(reason),'')) not between 3 and 500 then
    raise exception 'Indica una cantidad y el motivo del ajuste';
  end if;
  update lagrita.products p set stock = stock + delta, updated_at = clock_timestamp()
    where p.id = product and p.stock + delta >= 0 returning stock into balance;
  if not found then raise exception 'Producto inexistente o el ajuste deja saldo negativo'; end if;
  insert into lagrita.inventory_movements(product_id,actor_id,kind,delta,stock_after,note)
    values(product,actor,'adjustment',delta,balance,reason);
  if not exists (select 1 from lagrita.sale_items i join lagrita.products p on p.id=i.product_id
      where p.stock < 0 and i.sale_id in (select sale_id from lagrita.sale_items where product_id=product)) then
    update lagrita.sales set reconciliation=false
      where reconciliation and id in (select sale_id from lagrita.sale_items where product_id=product);
  end if;
  return balance;
end $$;


notify pgrst,'reload schema';

-- ===== 202611140009_costos_ganancia.sql =====
-- 009: precio de venta calculado desde costo neto y ganancia sobre costo.
-- No cambia los precios actuales. Se activa por producto al guardar su costo y porcentaje.

create table lagrita_private.product_costs (
  product_id uuid primary key references lagrita.products(id),
  net_cost numeric(14,4) not null check(net_cost > 0),
  markup_percent numeric(9,4) not null check(markup_percent between 0 and 10000),
  updated_at timestamptz not null default clock_timestamp()
);
alter table lagrita_private.product_costs enable row level security;
revoke all on lagrita_private.product_costs from public,anon,authenticated;

create function lagrita_private.write_product_core(actor uuid, data jsonb, expected timestamptz)
returns lagrita.products language plpgsql set search_path = ''
as $$
declare p lagrita.products; old lagrita.products;
begin
  perform pg_advisory_xact_lock(50422);
  select * into old from lagrita.products where code = upper(btrim(data->>'code')) for update;
  if old.updated_at is distinct from expected then
    raise exception 'El producto cambió después de la revisión: %', data->>'code';
  end if;
  if old.id is null then
    insert into lagrita.products (code, name, barcode, ingredient, strength, presentation, category, laboratory, price, stock, min_stock, batch, expiration, active)
    values (upper(btrim(data->>'code')), btrim(data->>'name'), nullif(btrim(data->>'barcode'), ''),
      coalesce(data->>'ingredient',''), coalesce(data->>'strength',''), coalesce(data->>'presentation',''),
      coalesce(data->>'category',''), coalesce(data->>'laboratory',''), (data->>'price')::numeric,
      greatest(0,coalesce((data->>'stock')::integer,0)), coalesce((data->>'min_stock')::integer,0),
      nullif(data->>'batch',''), nullif(data->>'expiration','')::date, ((data->>'price') is not null and coalesce((data->>'active')::boolean,true)))
    returning * into p;
    if p.stock > 0 then
      insert into lagrita.inventory_movements(product_id,actor_id,kind,delta,stock_after)
      values(p.id,actor,'initial',p.stock,p.stock);
    end if;
  else
    if data ? 'stock' and (data->>'stock')::integer is distinct from old.stock then
      raise exception 'Las existencias de productos existentes requieren un ajuste auditado';
    end if;
    update lagrita.products set
      name = coalesce(btrim(data->>'name'), old.name),
      barcode = case when data ? 'barcode' then nullif(btrim(data->>'barcode'),'') else old.barcode end,
      ingredient = coalesce(data->>'ingredient', old.ingredient), strength = coalesce(data->>'strength',old.strength),
      presentation = coalesce(data->>'presentation', old.presentation), category = coalesce(data->>'category',old.category),
      laboratory = coalesce(data->>'laboratory',old.laboratory), price = coalesce((data->>'price')::numeric,old.price),
      min_stock = coalesce((data->>'min_stock')::integer,old.min_stock),
      batch = case when data ? 'batch' then nullif(data->>'batch','') else old.batch end,
      expiration = case when data ? 'expiration' then nullif(data->>'expiration','')::date else old.expiration end,
      active = coalesce((data->>'price')::numeric, old.price) is not null and coalesce((data->>'active')::boolean,old.active), updated_at = clock_timestamp()
    where id = old.id returning * into p;
  end if;
  if p.price is not null and (p.price is distinct from old.price or p.name is distinct from old.name or p.active is distinct from old.active) then
    insert into lagrita.product_prices(product_id,amount,product_name,sellable) values(p.id,p.price,p.name,p.active);
  end if;
  insert into lagrita.audit_logs(actor_id,action,entity_id,detail)
  values(actor,'product.write',p.id,jsonb_build_object('before',to_jsonb(old),'after',to_jsonb(p)));
  return p;
end $$;

create or replace function lagrita_private.write_product(actor uuid, data jsonb, expected timestamptz)
returns lagrita.products language plpgsql set search_path = '' as $$
declare p lagrita.products; old_cost lagrita_private.product_costs; adjusted jsonb := data - 'net_cost' - 'markup_percent' - 'pricing_mode';
  cost numeric; percentage numeric; selling numeric; mode text := data->>'pricing_mode'; use_cost boolean;
begin
  perform pg_advisory_xact_lock(50422);
  if mode is not null and mode not in ('manual','cost') then raise exception 'Modo de precio inválido'; end if;
  select c.* into old_cost from lagrita_private.product_costs c join lagrita.products existing_product on existing_product.id=c.product_id
    where existing_product.code=upper(btrim(data->>'code'));
  use_cost := mode = 'cost' or (mode is distinct from 'manual' and (old_cost.product_id is not null or data ? 'net_cost' or data ? 'markup_percent'));
  if coalesce(use_cost,false) then
    cost := case when data ? 'net_cost' then (data->>'net_cost')::numeric else old_cost.net_cost end;
    percentage := case when data ? 'markup_percent' then (data->>'markup_percent')::numeric else old_cost.markup_percent end;
    if cost is null or cost <= 0 or cost > 9999999999.9999 or cost <> round(cost,4)
      or percentage is null or percentage < 0 or percentage > 10000 or percentage <> round(percentage,4) then
      raise exception 'Revisa el costo neto y el porcentaje de ganancia sobre costo';
    end if;
    selling := round(cost * (1 + percentage / 100),2);
    if selling <= 0 or selling > 999999999999.99 then raise exception 'El precio calculado está fuera de rango'; end if;
    adjusted := adjusted || jsonb_build_object('price',selling);
  end if;
  p := lagrita_private.write_product_core(actor,adjusted,expected);
  if coalesce(use_cost,false) then
    insert into lagrita_private.product_costs(product_id,net_cost,markup_percent) values(p.id,cost,percentage)
      on conflict(product_id) do update set net_cost=excluded.net_cost,markup_percent=excluded.markup_percent,updated_at=clock_timestamp();
  elsif mode = 'manual' then
    delete from lagrita_private.product_costs where product_id=p.id;
  end if;
  if coalesce(use_cost,false) or mode = 'manual' then
    insert into lagrita.audit_logs(actor_id,action,entity_id,detail) values(actor,'product.pricing',p.id,
      jsonb_build_object('mode',case when coalesce(use_cost,false) then 'cost' else 'manual' end,'cost',cost,'markup_percent',percentage,'price',p.price));
  end if;
  return p;
end $$;
revoke execute on function lagrita_private.write_product_core(uuid,jsonb,timestamptz),lagrita_private.write_product(uuid,jsonb,timestamptz) from public,anon,authenticated;

create or replace function lagrita.catalog() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare admin boolean;
begin
  perform lagrita_private.require_role();
  admin := lagrita_private.app_role() = 'admin';
  return jsonb_build_object(
    'pricing_enabled',true,
    'products',(select coalesce(jsonb_agg(to_jsonb(p) || jsonb_build_object('price_id',pr.id) ||
      case when admin then jsonb_build_object('net_cost',c.net_cost,'markup_percent',c.markup_percent) else '{}'::jsonb end
      order by p.name,p.code),'[]')
      from lagrita.products p left join lagrita_private.product_costs c on c.product_id=p.id
      left join lateral (select id from lagrita.product_prices where product_id=p.id order by created_at desc,id desc limit 1) pr on true
      where (p.active and p.price is not null and pr.id is not null) or admin),
    'settings',(select to_jsonb(s) from lagrita.settings s),
    'rate',(select to_jsonb(r) from lagrita.exchange_rates r order by created_at desc,id desc limit 1),
    'methods',(select coalesce(jsonb_agg(to_jsonb(m) order by m.label),'[]') from lagrita.payment_methods m where m.active)
  );
end $$;
notify pgrst,'reload schema';

-- ===== 202611140010_inventario_simple.sql =====
-- 010: formulario simple y porcentaje general. Conserva precios, stock, metadatos y ventas.

select pg_advisory_xact_lock(50422);
select set_config('farmacia.inventario_antes_simple',coalesce((select md5(string_agg((to_jsonb(p)-'active'-'updated_at')::text,',' order by id)) from lagrita.products p),''),true);
alter table lagrita.settings add column markup_percent numeric(9,4) not null default 25
  check (markup_percent between 0 and 10000);
-- Activo y pendiente de precio son estados independientes. La venta sigue exigiendo precio positivo.
alter table lagrita.products drop constraint if exists products_active_requires_price;
create or replace function lagrita_private.write_product_core(actor uuid, data jsonb, expected timestamptz)
returns lagrita.products language plpgsql set search_path = ''
as $$
declare p lagrita.products; old lagrita.products;
begin
  perform pg_advisory_xact_lock(50422);
  select * into old from lagrita.products where code = upper(btrim(data->>'code')) for update;
  if old.updated_at is distinct from expected then
    raise exception 'El producto cambió después de la revisión: %', data->>'code';
  end if;
  if old.id is null then
    insert into lagrita.products (code, name, barcode, ingredient, strength, presentation, category, laboratory, price, stock, min_stock, batch, expiration, active)
    values (upper(btrim(data->>'code')), btrim(data->>'name'), nullif(btrim(data->>'barcode'), ''),
      coalesce(data->>'ingredient',''), coalesce(data->>'strength',''), coalesce(data->>'presentation',''),
      coalesce(data->>'category',''), coalesce(data->>'laboratory',''), (data->>'price')::numeric,
      greatest(0,coalesce((data->>'stock')::integer,0)), coalesce((data->>'min_stock')::integer,0),
      nullif(data->>'batch',''), nullif(data->>'expiration','')::date, coalesce((data->>'active')::boolean,true))
    returning * into p;
    if p.stock > 0 then
      insert into lagrita.inventory_movements(product_id,actor_id,kind,delta,stock_after)
      values(p.id,actor,'initial',p.stock,p.stock);
    end if;
  else
    if data ? 'stock' and (data->>'stock')::integer is distinct from old.stock then
      raise exception 'Las existencias de productos existentes requieren un ajuste auditado';
    end if;
    update lagrita.products set
      name = coalesce(btrim(data->>'name'), old.name),
      barcode = case when data ? 'barcode' then nullif(btrim(data->>'barcode'),'') else old.barcode end,
      ingredient = coalesce(data->>'ingredient', old.ingredient), strength = coalesce(data->>'strength',old.strength),
      presentation = coalesce(data->>'presentation', old.presentation), category = coalesce(data->>'category',old.category),
      laboratory = coalesce(data->>'laboratory',old.laboratory), price = coalesce((data->>'price')::numeric,old.price),
      min_stock = coalesce((data->>'min_stock')::integer,old.min_stock),
      batch = case when data ? 'batch' then nullif(data->>'batch','') else old.batch end,
      expiration = case when data ? 'expiration' then nullif(data->>'expiration','')::date else old.expiration end,
      active = coalesce((data->>'active')::boolean,old.active), updated_at = clock_timestamp()
    where id = old.id returning * into p;
  end if;
  if p.price is not null and (p.price is distinct from old.price or p.name is distinct from old.name or p.active is distinct from old.active) then
    insert into lagrita.product_prices(product_id,amount,product_name,sellable) values(p.id,p.price,p.name,p.active);
  end if;
  insert into lagrita.audit_logs(actor_id,action,entity_id,detail)
  values(actor,'product.write',p.id,jsonb_build_object('before',to_jsonb(old),'after',to_jsonb(p)));
  return p;
end $$;

create or replace function lagrita_private.write_product(actor uuid, data jsonb, expected timestamptz)
returns lagrita.products language plpgsql set search_path = '' as $$
declare p lagrita.products; old_cost lagrita_private.product_costs; adjusted jsonb := data - 'net_cost' - 'markup_percent' - 'pricing_mode';
  cost numeric; percentage numeric; selling numeric; mode text := data->>'pricing_mode'; use_cost boolean;
begin
  perform pg_advisory_xact_lock(50422);
  if mode is not null and mode not in ('manual','cost','global_cost') then raise exception 'Modo de precio inválido'; end if;
  select c.* into old_cost from lagrita_private.product_costs c join lagrita.products existing_product on existing_product.id=c.product_id
    where existing_product.code=upper(btrim(data->>'code'));
  use_cost := mode in ('cost','global_cost') or (mode is distinct from 'manual' and (old_cost.product_id is not null or data ? 'net_cost' or data ? 'markup_percent'));
  if coalesce(use_cost,false) then
    cost := case when data ? 'net_cost' then (data->>'net_cost')::numeric else old_cost.net_cost end;
    percentage := case when mode = 'global_cost' then (select markup_percent from lagrita.settings where id) when data ? 'markup_percent' then (data->>'markup_percent')::numeric else old_cost.markup_percent end;
    if cost is null or cost <= 0 or cost > 9999999999.9999 or cost <> round(cost,4)
      or percentage is null or percentage < 0 or percentage > 10000 or percentage <> round(percentage,4) then
      raise exception 'Revisa el costo neto y el porcentaje de ganancia sobre costo';
    end if;
    selling := round(cost * (1 + percentage / 100),2);
    if selling <= 0 or selling > 999999999999.99 then raise exception 'El precio calculado está fuera de rango'; end if;
    adjusted := adjusted || jsonb_build_object('price',selling);
  end if;
  p := lagrita_private.write_product_core(actor,adjusted,expected);
  if coalesce(use_cost,false) then
    insert into lagrita_private.product_costs(product_id,net_cost,markup_percent) values(p.id,cost,percentage)
      on conflict(product_id) do update set net_cost=excluded.net_cost,markup_percent=excluded.markup_percent,updated_at=clock_timestamp();
  elsif mode = 'manual' then
    delete from lagrita_private.product_costs where product_id=p.id;
  end if;
  if coalesce(use_cost,false) or mode = 'manual' then
    insert into lagrita.audit_logs(actor_id,action,entity_id,detail) values(actor,'product.pricing',p.id,
      jsonb_build_object('mode',case when coalesce(use_cost,false) then 'cost' else 'manual' end,'cost',cost,'markup_percent',percentage,'price',p.price));
  end if;
  return p;
end $$;

create function lagrita.save_simple_product(data jsonb, expected timestamptz default null) returns uuid
language plpgsql security definer set search_path = '' as $$
declare actor uuid := lagrita_private.require_role(true); old lagrita.products; p lagrita.products;
  current_percent numeric; name text := btrim(data->>'name'); adjusted jsonb;
begin
  perform pg_advisory_xact_lock(50422);
  select markup_percent into current_percent from lagrita.settings where id;
  if data->>'expected_markup' is null or (data->>'expected_markup')::numeric is distinct from current_percent then
    raise exception 'El porcentaje general cambió. Actualiza el catálogo antes de guardar';
  end if;
  if name is null or length(name) not between 1 and 200 then raise exception 'Revisa el nombre del producto'; end if;
  if data ? 'id' then
    select * into old from lagrita.products where id=(data->>'id')::uuid for update;
    if old.id is null then raise exception 'Producto no encontrado'; end if;
  elsif expected is not null then raise exception 'Producto no encontrado'; end if;
  adjusted := jsonb_build_object('code',coalesce(old.code,'FW-'||gen_random_uuid()::text),'name',name,'active',true);
  if data ? 'net_cost' then
    adjusted := adjusted || jsonb_build_object('pricing_mode','global_cost','net_cost',data->'net_cost');
  elsif old.id is null or exists(select 1 from lagrita_private.product_costs where product_id=old.id) then
    raise exception 'Introduce un precio de costo válido';
  end if;
  p := lagrita_private.write_product(actor,adjusted,expected);
  return p.id;
end $$;
revoke execute on function lagrita.save_simple_product(jsonb,timestamptz) from public,anon;
grant execute on function lagrita.save_simple_product(jsonb,timestamptz) to authenticated;

create function lagrita.save_markup_percent(percentage numeric, expected numeric) returns void
language plpgsql security definer set search_path = '' as $$
declare actor uuid := lagrita_private.require_role(true); before numeric; p record; affected integer := 0;
begin
  perform pg_advisory_xact_lock(50422);
  if percentage is null or percentage < 0 or percentage > 10000 or percentage <> round(percentage,4) then
    raise exception 'Indica un porcentaje entre 0 y 10000, con hasta cuatro decimales';
  end if;
  select markup_percent into before from lagrita.settings where id for update;
  if expected is distinct from before then raise exception 'El porcentaje cambió. Actualiza la configuración'; end if;
  -- Valida todo antes de cambiar cualquier precio: un costo fuera de rango revierte la transacción.
  if exists(select 1 from lagrita_private.product_costs where round(net_cost*(1+percentage/100),2) <= 0
    or round(net_cost*(1+percentage/100),2) > 999999999999.99) then
    raise exception 'El porcentaje produce precios fuera de rango';
  end if;
  update lagrita.settings set markup_percent=percentage where id;
  for p in select pr.code,pr.updated_at,c.net_cost from lagrita.products pr join lagrita_private.product_costs c on c.product_id=pr.id
    where pr.price is distinct from round(c.net_cost*(1+percentage/100),2) or c.markup_percent is distinct from percentage
  loop
    perform lagrita_private.write_product(actor,jsonb_build_object('code',p.code,'pricing_mode','global_cost','net_cost',p.net_cost),p.updated_at);
    affected := affected + 1;
  end loop;
  insert into lagrita.audit_logs(actor_id,action,detail) values(actor,'settings.markup',jsonb_build_object('before',before,'after',percentage,'products',affected));
end $$;
revoke execute on function lagrita.save_markup_percent(numeric,numeric) from public,anon;
grant execute on function lagrita.save_markup_percent(numeric,numeric) to authenticated;

create or replace function lagrita.catalog() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare admin boolean;
begin
  perform lagrita_private.require_role();
  admin := lagrita_private.app_role() = 'admin';
  return jsonb_build_object(
    'pricing_enabled',true, 'simple_pricing_enabled',true,
    'products',(select coalesce(jsonb_agg(to_jsonb(p) || jsonb_build_object('price_id',pr.id) ||
      case when admin then jsonb_build_object('net_cost',c.net_cost,'markup_percent',c.markup_percent) else '{}'::jsonb end
      order by p.name,p.code),'[]')
      from lagrita.products p left join lagrita_private.product_costs c on c.product_id=p.id
      left join lateral (select id from lagrita.product_prices where product_id=p.id order by created_at desc,id desc limit 1) pr on true
      where (p.active and p.price is not null and pr.id is not null) or admin),
    'settings',(select to_jsonb(s) from lagrita.settings s),
    'rate',(select to_jsonb(r) from lagrita.exchange_rates r order by created_at desc,id desc limit 1),
    'methods',(select coalesce(jsonb_agg(to_jsonb(m) order by m.label),'[]') from lagrita.payment_methods m where m.active)
  );
end $$;

-- Activación única: registra el estado anterior y crea versiones vendibles solo cuando hay precio.
do $$
declare actor uuid; changed jsonb;
begin
  perform pg_advisory_xact_lock(50422);
  select id into actor from lagrita.profiles where role='admin' and active order by id limit 1;
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'active',active)),'[]') into changed from lagrita.products where not active;
  if jsonb_array_length(changed)>0 then
    if actor is null then raise exception 'Se requiere un administrador activo'; end if;
    insert into lagrita.audit_logs(actor_id,action,detail) values(actor,'products.activate_all',jsonb_build_object('before',changed));
    with activated as (
      update lagrita.products set active=true,updated_at=clock_timestamp() where not active returning *
    ) insert into lagrita.product_prices(product_id,amount,product_name,sellable)
      select id,price,name,true from activated where price is not null;
  end if;
end $$;
revoke execute on function lagrita_private.write_product_core(uuid,jsonb,timestamptz),lagrita_private.write_product(uuid,jsonb,timestamptz) from public,anon,authenticated;
do $$ begin
  if coalesce((select md5(string_agg((to_jsonb(p)-'active'-'updated_at')::text,',' order by id)) from lagrita.products p),'')
    is distinct from current_setting('farmacia.inventario_antes_simple') then
    raise exception 'Cambios inesperados en los datos del inventario: se revierte la migración';
  end if;
end $$;
notify pgrst,'reload schema';

-- ===== 202611140011_turno_administracion.sql =====
-- 011: catálogo completo con pendientes de precio y turnos propios de administración.
-- La caja 4 representa Administración. No se reasignan ventas anteriores ni se modifican productos.

alter table lagrita.register_shifts drop constraint register_shifts_register_no_check;
alter table lagrita.register_shifts add constraint register_shifts_register_no_check check(register_no between 1 and 4);
alter table lagrita.sales drop constraint sales_register_no_check;
alter table lagrita.sales add constraint sales_register_no_check check(register_no between 1 and 4);
alter table lagrita.settings add column admin_shifts_started_at timestamptz not null default clock_timestamp();
create function lagrita_private.operator_register(actor uuid) returns smallint
language sql stable set search_path = '' as $$
  select case when role='admin' then 4::smallint else register_no end from lagrita.profiles where id=actor and active;
$$;
revoke execute on function lagrita_private.operator_register(uuid) from public,anon,authenticated;
create or replace function lagrita.open_register_shift(request_id uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare actor uuid := lagrita_private.require_role(); p lagrita.profiles; previous lagrita.register_shifts; box smallint;
begin
  select * into p from lagrita.profiles where id = actor;
  box := lagrita_private.operator_register(actor);
  if box is null then raise exception 'Tu usuario debe tener una caja asignada'; end if;
  if request_id is null then raise exception 'Falta identificar el turno'; end if;
  perform pg_advisory_xact_lock(50423,box::integer);
  select * into previous from lagrita.register_shifts where id = request_id;
  if previous.id is not null then
    if previous.cashier_id <> actor then raise exception 'Turno no autorizado'; end if;
    return previous.id;
  end if;
  select * into previous from lagrita.register_shifts where register_no = box and ended_at is null;
  if previous.id is not null then
    if previous.cashier_id <> actor then raise exception 'La caja tiene un turno abierto de otra cajera'; end if;
    return previous.id;
  end if;
  insert into lagrita.register_shifts(id,register_no,cashier_id,cashier_name)
    values(request_id,box,actor,p.username);
  return request_id;
end $$;

create or replace function lagrita.authorize_device() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare actor uuid := lagrita_private.require_role(); g lagrita.device_grants; s lagrita.settings; box smallint; turn uuid;
begin
  perform pg_advisory_xact_lock(50422);
  box := lagrita_private.operator_register(actor);
  if box is not null then
    perform pg_advisory_xact_lock(50423,box::integer);
    select id into turn from lagrita.register_shifts where register_no = box and cashier_id = actor and ended_at is null;
  end if;
  select * into strict s from lagrita.settings;
  insert into lagrita.device_grants(cashier_id,expires_at,rate_hours,stale_policy,methods,shift_id,shift_required)
  values(actor,clock_timestamp() + make_interval(hours => s.offline_hours),s.rate_hours,s.stale_policy,
    array(select code from lagrita.payment_methods where active),turn,box is not null) returning * into g;
  return to_jsonb(g) || jsonb_build_object('catalog',lagrita.catalog());
end $$;

create or replace function lagrita_private.assign_sale_register() returns trigger
language plpgsql set search_path = '' as $$
declare g lagrita.device_grants; turn lagrita.register_shifts;
begin
  new.register_no := lagrita_private.operator_register(new.cashier_id);
  if new.register_no is null then return new; end if;
  perform pg_advisory_xact_lock(50423,new.register_no::integer);
  select * into g from lagrita.device_grants where id = (new.payload->>'grant_id')::uuid;
  if g.shift_required then
    if g.shift_id is null then raise exception 'Inicia un turno y actualiza el dispositivo antes de vender'; end if;
    select * into turn from lagrita.register_shifts where id = g.shift_id;
    if turn.id is null or turn.cashier_id <> new.cashier_id or turn.register_no <> new.register_no
      or new.occurred_at < turn.started_at or (turn.ended_at is not null and new.occurred_at >= turn.ended_at) then
      raise exception 'La venta está fuera del turno autorizado. Actualiza el dispositivo';
    end if;
    new.shift_id := turn.id;
  else
    select * into turn from lagrita.register_shifts s where s.cashier_id = new.cashier_id
      and s.register_no = new.register_no and new.occurred_at >= s.started_at
      and (s.ended_at is null or new.occurred_at < s.ended_at) order by s.started_at desc limit 1;
    if turn.id is not null then new.shift_id := turn.id;
    elsif (new.register_no=4 and new.occurred_at >= (select admin_shifts_started_at from lagrita.settings where id)) or exists (select 1 from lagrita.register_shifts s where s.cashier_id = new.cashier_id and s.started_at <= new.occurred_at) then
      raise exception 'Inicia un turno y actualiza el dispositivo antes de vender';
    end if;
  end if;
  -- Las autorizaciones anteriores a 007 conservan sus ventas sin turno.
  return new;
end $$;

create or replace function lagrita.close_register_shift(shift uuid) returns integer
language plpgsql security definer set search_path = '' as $$
declare actor uuid := lagrita_private.require_role(); turn lagrita.register_shifts; previous lagrita.shift_closures; snapshot jsonb;
begin
  select * into turn from lagrita.register_shifts where id = shift and cashier_id = actor;
  if turn.id is null then raise exception 'Turno no autorizado'; end if;
  perform pg_advisory_xact_lock(50423,turn.register_no::integer);
  update lagrita.register_shifts set ended_at = coalesce(ended_at,clock_timestamp()) where id = shift;
  snapshot := lagrita_private.shift_summary(shift);
  select * into previous from lagrita.shift_closures where shift_id = shift order by revision desc limit 1;
  if previous.revision is not null and previous.summary = snapshot then return previous.revision; end if;
  insert into lagrita.shift_closures(shift_id,revision,summary) values(shift,coalesce(previous.revision,0)+1,snapshot)
    returning revision into previous.revision;
  return previous.revision;
end $$;

create or replace function lagrita.register_shift_day(report_day date) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare actor uuid := lagrita_private.require_role(); admin boolean := lagrita_private.app_role() = 'admin';
begin
  if report_day is null or report_day > (current_timestamp at time zone 'America/Caracas')::date then
    raise exception 'Selecciona una fecha válida';
  end if;
  return coalesce((select jsonb_agg(to_jsonb(t) order by t.register_no,t.started_at) from (
    select s.id,s.cashier_id,s.register_no,s.cashier_name,s.business_day,s.started_at,s.ended_at,
      lagrita_private.shift_summary(s.id) - 'sale_ids' as summary,
      case when c.revision is not null then jsonb_build_object('revision',c.revision,'closed_at',c.closed_at,'summary',c.summary - 'sale_ids') end as closure,
      c.revision is not null and c.summary <> lagrita_private.shift_summary(s.id) as changed
    from lagrita.register_shifts s
    left join lateral (select * from lagrita.shift_closures where shift_id = s.id order by revision desc limit 1) c on true
    where (admin or s.cashier_id = actor) and (s.business_day = report_day or s.ended_at is null)
  ) t), '[]'::jsonb);
end $$;
create or replace function lagrita.register_day(report_day date)
returns jsonb language plpgsql stable security definer set search_path = ''
as $$
declare
  actor uuid := lagrita_private.require_role();
  admin boolean := lagrita_private.app_role() = 'admin';
begin
  if report_day is null or report_day > (current_timestamp at time zone 'America/Caracas')::date then
    raise exception 'Selecciona una fecha válida de cierre';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'register_no', b.no, 'username', p.username, 'summary', s.summary - 'sale_ids',
      'closure', case when c.revision is not null then jsonb_build_object(
        'revision', c.revision, 'closed_at', c.closed_at, 'cashier_name', c.cashier_name,
        'summary', c.summary - 'sale_ids'
      ) end,
      'changed', c.revision is not null and c.summary <> s.summary
    ) order by b.no)
    from generate_series(1, 4) as b(no)
    left join lateral (select id,username from lagrita.profiles where active and (register_no=b.no or (b.no=4 and role='admin')) order by id limit 1) p on true
    cross join lateral (select lagrita_private.register_summary(b.no, report_day) as summary) s
    left join lateral (
      select revision, closed_at, cashier_name, summary
      from lagrita.register_closures c
      where c.register_no = b.no and c.business_day = report_day
      order by revision desc limit 1
    ) c on true
    where admin or p.id = actor
  ), '[]'::jsonb);
end $$;

create or replace function lagrita.catalog() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare admin boolean;
begin
  perform lagrita_private.require_role();
  admin := lagrita_private.app_role() = 'admin';
  return jsonb_build_object(
    'pricing_enabled',true, 'simple_pricing_enabled',true, 'admin_shifts_enabled',true,
    'products',(select coalesce(jsonb_agg(to_jsonb(p) || jsonb_build_object('price_id',pr.id) ||
      case when admin then jsonb_build_object('net_cost',c.net_cost,'markup_percent',c.markup_percent) else '{}'::jsonb end
      order by p.name,p.code),'[]')
      from lagrita.products p left join lagrita_private.product_costs c on c.product_id=p.id
      left join lateral (select id from lagrita.product_prices where product_id=p.id order by created_at desc,id desc limit 1) pr on true
      where p.active or admin),
    'settings',(select to_jsonb(s) from lagrita.settings s),
    'rate',(select to_jsonb(r) from lagrita.exchange_rates r order by created_at desc,id desc limit 1),
    'methods',(select coalesce(jsonb_agg(to_jsonb(m) order by m.label),'[]') from lagrita.payment_methods m where m.active)
  );
end $$;


notify pgrst,'reload schema';

-- ===== 202611160012_cambio_metodos_moneda.sql =====
-- 012: cambio estimado automático y métodos específicos por moneda.
-- Conserva todos los comprobantes, cierres, precios y existencias.

alter table lagrita.device_grants add column payment_rules boolean not null default false;
insert into lagrita.payment_methods(code,label,active) values
  ('card','Punto de venta',true),('zelle','Zelle',true),('transfer_co','Transferencia colombiana',true)
  on conflict(code) do update set label=excluded.label,active=true;
create function lagrita_private.method_currency_allowed(method text,currency text) returns boolean
language sql immutable set search_path='' as $$
 select coalesce(case currency
  when 'USD' then method in ('cash','zelle')
  when 'VES' then method in ('transfer','mobile','card')
  when 'COP' then method in ('cash','transfer_co')
  else false end,false);
$$;
revoke execute on function lagrita_private.method_currency_allowed(text,text) from public,anon,authenticated;
create or replace function lagrita.authorize_device() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare actor uuid := lagrita_private.require_role(); g lagrita.device_grants; s lagrita.settings; box smallint; turn uuid;
begin
  perform pg_advisory_xact_lock(50422);
  box := lagrita_private.operator_register(actor);
  if box is not null then
    perform pg_advisory_xact_lock(50423,box::integer);
    select id into turn from lagrita.register_shifts where register_no = box and cashier_id = actor and ended_at is null;
  end if;
  select * into strict s from lagrita.settings;
  insert into lagrita.device_grants(cashier_id,expires_at,rate_hours,stale_policy,methods,shift_id,shift_required,payment_rules)
  values(actor,clock_timestamp() + make_interval(hours => s.offline_hours),s.rate_hours,s.stale_policy,
    array(select code from lagrita.payment_methods where active),turn,box is not null,true) returning * into g;
  return to_jsonb(g) || jsonb_build_object('catalog',lagrita.catalog());
end $$;

create or replace function lagrita.confirm_sale(data jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  actor uuid := lagrita_private.require_role();
  sale_uuid uuid := (data->>'id')::uuid;
  previous lagrita.sales;
  g lagrita.device_grants;
  p lagrita.products;
  price lagrita.product_prices;
  fx lagrita.exchange_rates;
  line jsonb;
  sold_at timestamptz := (data->>'occurred_at')::timestamptz;
  item_id uuid;
  customer uuid := (data->>'customer_id')::uuid;
  quantity integer;
  number_of_lines integer := 0;
  total numeric := 0;
  discount_amount numeric := coalesce((data->>'discount')::numeric,0);
  paid numeric := 0;
  amount numeric;
  change_given numeric;
  estimated_change numeric;
  applied_rate numeric;
  converted numeric;
  currency text;
  method text;
  balance integer;
  needs_reconciliation boolean := false;
  tracks_stock boolean;
begin
  select stock_tracking into tracks_stock from lagrita.settings;
  if sale_uuid is null then raise exception 'Identificador de venta requerido'; end if;
  perform pg_advisory_xact_lock(hashtextextended(sale_uuid::text,2));
  select * into previous from lagrita.sales where id = sale_uuid;
  if found then
    if previous.cashier_id <> actor or previous.payload <> data then
      raise exception 'El identificador de venta ya está en uso';
    end if;
    return jsonb_build_object('id', previous.id, 'reconciliation', previous.reconciliation);
  end if;
  select * into g from lagrita.device_grants where id = (data->>'grant_id')::uuid and cashier_id = actor;
  if g.id is null or sold_at is null or sold_at < g.issued_at - interval '2 minutes'
    or sold_at > g.expires_at or sold_at > clock_timestamp() + interval '2 minutes' then
    raise exception 'La venta está fuera del período autorizado del dispositivo';
  end if;
  if coalesce(jsonb_typeof(data->'items'),'') <> 'array' or jsonb_array_length(data->'items') not between 1 and 100
    or coalesce(jsonb_typeof(data->'payments'),'') <> 'array' or jsonb_array_length(data->'payments') not between 1 and 20 then
    raise exception 'La venta requiere productos y pagos válidos';
  end if;
  if customer is not null and not exists (
    select 1 from lagrita.customers where id=customer and (owner_id=actor or lagrita_private.app_role()='admin')
  ) then raise exception 'Cliente fuera de tu alcance'; end if;
  select * into fx from lagrita.exchange_rates where created_at <= g.issued_at order by created_at desc,id desc limit 1;
  if fx.id is distinct from (data->>'rate_id')::uuid then raise exception 'Tasa distinta de la autorizada'; end if;

  for line in select value from jsonb_array_elements(data->'items') order by value->>'product_id' loop
    item_id := (line->>'product_id')::uuid;
    quantity := (line->>'quantity')::integer;
    select * into p from lagrita.products where id=item_id for update;
    select * into price from lagrita.product_prices where product_id=item_id and created_at <= g.issued_at
      order by created_at desc,id desc limit 1;
    if p.id is null or price.id is null or not price.sellable or price.id is distinct from (line->>'price_id')::uuid
      or quantity is null or quantity not between 1 and 10000 then
      raise exception 'Producto, cantidad o precio fuera del catálogo autorizado';
    end if;
    total := total + quantity * price.amount;
  end loop;

  if discount_amount < 0 or discount_amount >= total or discount_amount <> round(discount_amount,2)
    or (discount_amount > 0 and lagrita_private.app_role() <> 'admin') then raise exception 'Descuento no autorizado o inválido'; end if;
  total := total - discount_amount;
  insert into lagrita.sales(id,cashier_id,customer_id,cashier_name,customer_name,occurred_at,rate_id,total,discount,payload)
  values(sale_uuid,actor,customer,(select username from lagrita.profiles where id=actor),
    (select name from lagrita.customers where id=customer),sold_at,fx.id,total,discount_amount,data);

  for line in select value from jsonb_array_elements(data->'items') order by value->>'product_id' loop
    item_id := (line->>'product_id')::uuid;
    quantity := (line->>'quantity')::integer;
    select * into price from lagrita.product_prices where id=(line->>'price_id')::uuid;
    if tracks_stock then
      update lagrita.products set stock=stock-quantity, updated_at=clock_timestamp()
        where id=item_id returning * into p;
      balance := p.stock;
      needs_reconciliation := needs_reconciliation or balance < 0 or not p.active;
    end if;
    insert into lagrita.sale_items(sale_id,product_id,price_id,name,quantity,unit_price)
      values(sale_uuid,item_id,price.id,price.product_name,quantity,price.amount);
    if tracks_stock then
      insert into lagrita.inventory_movements(product_id,actor_id,sale_id,kind,delta,stock_after)
        values(item_id,actor,sale_uuid,'sale',-quantity,balance);
    end if;
  end loop;

  for line in select value from jsonb_array_elements(data->'payments') loop
    currency := line->>'currency';
    method := line->>'method';
    amount := (line->>'amount')::numeric;
    change_given := coalesce((line->>'change_amount')::numeric,0);
    applied_rate := case currency when 'USD' then 1 when 'VES' then fx.ves when 'COP' then fx.cop end;
    if g.payment_rules then
      estimated_change := greatest(amount-round(greatest(total-paid,0)*applied_rate,case when currency='COP' then 0 else 2 end),0);
      if change_given is distinct from estimated_change then raise exception 'El cambio no coincide con el cálculo automático'; end if;
    end if;
    if applied_rate is null or amount is null or amount <= 0 or change_given < 0 or change_given >= amount
      or amount <> round(amount,case when currency='COP' then 0 else 2 end)
      or change_given <> round(change_given,case when currency='COP' then 0 else 2 end)
      or method is null or not (method = any(g.methods))
      or (not g.payment_rules and method <> 'cash' and change_given <> 0)
      or (g.payment_rules and not lagrita_private.method_currency_allowed(method,currency)) then raise exception 'Pago inválido'; end if;
    if currency <> 'USD' and sold_at - fx.created_at > make_interval(hours => g.rate_hours)
      and (g.stale_policy = 'block' or not coalesce((data->>'stale_confirmed')::boolean,false)) then
      raise exception 'La tasa guardada excede la vigencia autorizada';
    end if;
    converted := round((amount-change_given)/applied_rate,2);
    paid := paid + converted;
    number_of_lines := number_of_lines + 1;
    insert into lagrita.sale_payments(sale_id,line,method,currency,amount,change_amount,rate,usd)
      values(sale_uuid,number_of_lines,method,currency,amount,change_given,applied_rate,converted);
  end loop;
  if total <> paid then raise exception 'El pago neto debe coincidir con el total'; end if;
  update lagrita.sales set reconciliation=needs_reconciliation where id=sale_uuid;
  insert into lagrita.audit_logs(actor_id,action,entity_id,detail)
    values(actor,'sale.confirm',sale_uuid,jsonb_build_object('reconciliation',needs_reconciliation));
  return jsonb_build_object('id',sale_uuid,'reconciliation',needs_reconciliation);
end $$;


create or replace function lagrita.catalog() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare admin boolean;
begin
  perform lagrita_private.require_role();
  admin := lagrita_private.app_role() = 'admin';
  return jsonb_build_object(
    'pricing_enabled',true, 'simple_pricing_enabled',true, 'admin_shifts_enabled',true, 'payment_rules_enabled',true,
    'products',(select coalesce(jsonb_agg(to_jsonb(p) || jsonb_build_object('price_id',pr.id) ||
      case when admin then jsonb_build_object('net_cost',c.net_cost,'markup_percent',c.markup_percent) else '{}'::jsonb end
      order by p.name,p.code),'[]')
      from lagrita.products p left join lagrita_private.product_costs c on c.product_id=p.id
      left join lateral (select id from lagrita.product_prices where product_id=p.id order by created_at desc,id desc limit 1) pr on true
      where p.active or admin),
    'settings',(select to_jsonb(s) from lagrita.settings s),
    'rate',(select to_jsonb(r) from lagrita.exchange_rates r order by created_at desc,id desc limit 1),
    'methods',(select coalesce(jsonb_agg(to_jsonb(m) || jsonb_build_object('currencies',(select jsonb_agg(c) from unnest(array['USD','VES','COP']) c where lagrita_private.method_currency_allowed(m.code,c))) order by m.label),'[]') from lagrita.payment_methods m where m.active and (lagrita_private.method_currency_allowed(m.code,'USD') or lagrita_private.method_currency_allowed(m.code,'VES') or lagrita_private.method_currency_allowed(m.code,'COP')))
  );
end $$;



notify pgrst,'reload schema';

-- ===== 202611160013_panel_por_turno.sql =====
-- Panel: turno abierto o último turno cerrado de cada caja, sin recortar por día.

create function lagrita.register_overview() returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare actor uuid := lagrita_private.require_role(); admin boolean := lagrita_private.app_role()='admin';
begin
 return coalesce((select jsonb_agg(to_jsonb(t) order by t.register_no) from (
  select b.no as register_no,p.username,
   coalesce(c.summary,case when s.id is not null then lagrita_private.shift_summary(s.id) end,
    '{"sales":0,"units":0,"usd":0,"ves":0,"cop":0,"without_rate":0,"discounts":0,"products":[],"payments":[]}'::jsonb) - 'sale_ids' as summary,
   case when s.id is not null then jsonb_build_object('id',s.id,'started_at',s.started_at,'ended_at',s.ended_at,'cashier_name',s.cashier_name) end as turn,
   case when c.revision is not null then jsonb_build_object('revision',c.revision,'closed_at',c.closed_at,'cashier_name',s.cashier_name,'summary',c.summary-'sale_ids') end as closure,
   coalesce(c.revision is not null and c.summary<>lagrita_private.shift_summary(s.id),false) as changed
  from generate_series(1,4) b(no)
  left join lateral (select id,username from lagrita.profiles where active and (register_no=b.no or (b.no=4 and role='admin')) order by id limit 1) p on true
  left join lateral (select * from lagrita.register_shifts where register_no=b.no and (admin or cashier_id=actor) order by (ended_at is null) desc,started_at desc,id desc limit 1) s on true
  left join lateral (select * from lagrita.shift_closures where shift_id=s.id order by revision desc limit 1) c on true
  where admin or p.id=actor
 ) t),'[]'::jsonb);
end $$;
revoke execute on function lagrita.register_overview() from public,anon;
grant execute on function lagrita.register_overview() to authenticated;
notify pgrst,'reload schema';

-- ===== 202611190014_pendientes_anulaciones.sql =====
-- Aplicar junto con la versión de interfaz: controles de pendientes entre equipos.
-- No modifica productos ni precios. Aplicada en producción el 19-11-2026 con autorización.

create table lagrita_private.sale_sync_queue (
 sale_id uuid primary key, owner_id uuid not null references lagrita.profiles(id), device_id uuid not null,
 device_label text not null, grant_id uuid not null references lagrita.device_grants(id), shift_id uuid references lagrita.register_shifts(id),
 register_no smallint, payload jsonb not null, receipt jsonb not null,
 state text not null default 'pending' check(state in ('pending','synced','cancelled')),
 last_error text, updated_at timestamptz not null default clock_timestamp()
);
create index sale_sync_queue_shift on lagrita_private.sale_sync_queue(shift_id,state);
create table lagrita_private.sale_cancellations (
 sale_id uuid primary key, owner_id uuid not null references lagrita.profiles(id), actor_id uuid not null references lagrita.profiles(id),
 reason text not null check(length(btrim(reason)) between 3 and 500), cancelled_at timestamptz not null default clock_timestamp()
);
alter table lagrita_private.sale_sync_queue enable row level security;
alter table lagrita_private.sale_cancellations enable row level security;

create or replace function lagrita.report_pending_sales(device uuid, device_label text, entries jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor uuid:=lagrita_private.require_role(); entry jsonb; sale_uuid uuid; g lagrita.device_grants; existing lagrita.sales; cancelled lagrita_private.sale_cancellations; result jsonb:='[]'; box smallint; username text;
begin
 if device is null or jsonb_typeof(entries) is distinct from 'array' or jsonb_array_length(entries)>1000 then raise exception 'Lista de pendientes inválida'; end if;
 select p.username into username from lagrita.profiles p where p.id=actor;
 -- Adquiere todos los IDs antes del bloqueo de caja, igual que confirm_sale.
 for entry in select value from jsonb_array_elements(entries) order by value->'payload'->>'id' loop
  sale_uuid:=(entry->'payload'->>'id')::uuid;
  if sale_uuid is null then raise exception 'Identificador pendiente requerido'; end if;
  perform pg_advisory_xact_lock(hashtextextended(sale_uuid::text,2));
 end loop;
 box:=lagrita_private.operator_register(actor);
 if box is not null then perform pg_advisory_xact_lock(50423,box::integer); end if;
 for entry in select value from jsonb_array_elements(entries) order by value->'payload'->>'id' loop
  if pg_column_size(entry)>131072 then raise exception 'Comprobante pendiente demasiado grande'; end if;
  sale_uuid:=(entry->'payload'->>'id')::uuid;
  if sale_uuid is null then raise exception 'Identificador pendiente requerido'; end if;
  perform pg_advisory_xact_lock(hashtextextended(sale_uuid::text,2));
  select * into g from lagrita.device_grants where id=(entry->'payload'->>'grant_id')::uuid and cashier_id=actor;
  if g.id is null then raise exception 'Autorización pendiente ajena o inexistente'; end if;
  select * into cancelled from lagrita_private.sale_cancellations where sale_id=sale_uuid;
  if cancelled.sale_id is not null then
   if cancelled.owner_id<>actor then raise exception 'Operación fuera de tu alcance'; end if;
   result:=result||jsonb_build_array(jsonb_build_object('id',sale_uuid,'state','cancelled','reason',cancelled.reason));continue;
  end if;
  select * into existing from lagrita.sales where id=sale_uuid;
  if existing.id is not null then
   if existing.cashier_id<>actor or existing.payload is distinct from entry->'payload' then
    result:=result||jsonb_build_array(jsonb_build_object('id',sale_uuid,'state','conflict','reason','El identificador existe con otros datos; solicita revisión a administración.'));
   else
    update lagrita_private.sale_sync_queue set state='synced',payload='{}'::jsonb,receipt='{}'::jsonb,last_error=null,updated_at=clock_timestamp() where sale_id=sale_uuid;
    result:=result||jsonb_build_array(jsonb_build_object('id',sale_uuid,'state','synced','fiscal_status',existing.fiscal_status));
   end if;continue;
  end if;
  if exists(select 1 from lagrita_private.sale_sync_queue where sale_id=sale_uuid and owner_id<>actor) then raise exception 'Identificador pendiente fuera de tu alcance'; end if;
  insert into lagrita_private.sale_sync_queue(sale_id,owner_id,device_id,device_label,grant_id,shift_id,register_no,payload,receipt,last_error)
  values(sale_uuid,actor,device,left(coalesce(nullif(btrim(device_label),''),'Equipo '||username),80),g.id,g.shift_id,box,entry->'payload',
   (entry->'receipt')||jsonb_build_object('id',sale_uuid,'cashier_id',actor,'cashier_name',username),left(entry->'receipt'->>'error',1000))
  on conflict(sale_id) do update set payload=excluded.payload,receipt=excluded.receipt,last_error=excluded.last_error,updated_at=clock_timestamp()
   where lagrita_private.sale_sync_queue.owner_id=actor and lagrita_private.sale_sync_queue.state='pending';
  result:=result||jsonb_build_array(jsonb_build_object('id',sale_uuid,'state','pending'));
 end loop;
 return result;
end $$;

create function lagrita.pending_sale_records() returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare actor uuid:=lagrita_private.require_role(); admin boolean:=lagrita_private.app_role()='admin';
begin
 return coalesce((select jsonb_agg(r.receipt order by r.occurred_at desc) from (
  select q.receipt||jsonb_build_object('cashier_id',q.owner_id,'device_label',q.device_label,'remote_pending',true,
   'local',case when q.state='cancelled' then null when q.last_error is not null then 'error' else 'pending' end,
   'error',case when q.state='cancelled' then null else q.last_error end,
   'fiscal_status',case when q.state='cancelled' then 'void' else 'pending' end,'cancellation_reason',c.reason) as receipt,q.receipt->>'occurred_at' as occurred_at
  from lagrita_private.sale_sync_queue q left join lagrita_private.sale_cancellations c on c.sale_id=q.sale_id
  where (admin or q.owner_id=actor) and q.state in ('pending','cancelled') and not exists(select 1 from lagrita.sales s where s.id=q.sale_id)
  union all
  select jsonb_build_object('id',s.id,'occurred_at',s.occurred_at,'cashier_id',s.cashier_id,'cashier_name',s.cashier_name,
   'customer_id',s.customer_id,'customer_name',s.customer_name,'total',s.total,'discount',s.discount,'fiscal_status','void',
   'reconciliation',s.reconciliation,'cancellation_reason',c.reason,
   'sale_items',coalesce((select jsonb_agg(jsonb_build_object('product_id',i.product_id,'name',i.name,'quantity',i.quantity,'unit_price',i.unit_price)) from lagrita.sale_items i where i.sale_id=s.id),'[]'),
   'sale_payments',coalesce((select jsonb_agg(jsonb_build_object('currency',p.currency,'method',p.method,'amount',p.amount,'change_amount',p.change_amount,'usd',p.usd,'rate',p.rate)) from lagrita.sale_payments p where p.sale_id=s.id),'[]')),
   s.occurred_at::text
  from lagrita_private.sale_cancellations c join lagrita.sales s on s.id=c.sale_id where admin or c.owner_id=actor
 ) r),'[]'::jsonb);
end $$;

create function lagrita.cancel_sale_operation(sale uuid, reason text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor uuid:=lagrita_private.require_role(true); existing lagrita.sales; queued lagrita_private.sale_sync_queue; cancelled lagrita_private.sale_cancellations; owner uuid;
begin
 if sale is null or length(coalesce(btrim(reason),'')) not between 3 and 500 then raise exception 'Indica el motivo de anulación, entre 3 y 500 caracteres'; end if;
 perform pg_advisory_xact_lock(hashtextextended(sale::text,2));
 select * into cancelled from lagrita_private.sale_cancellations where sale_id=sale;
 if cancelled.sale_id is not null then return jsonb_build_object('state','cancelled','reason',cancelled.reason); end if;
 select * into existing from lagrita.sales where id=sale;
 select * into queued from lagrita_private.sale_sync_queue where sale_id=sale;
 if existing.id is null and queued.sale_id is null then raise exception 'La operación no está disponible. Sincroniza el equipo original para comunicar el pendiente antes de anular'; end if;
 owner:=coalesce(existing.cashier_id,queued.owner_id);
 if existing.id is not null and existing.fiscal_status<>'void' then
  perform lagrita.set_fiscal_status(sale,'void','',null,btrim(reason));
 end if;
 insert into lagrita_private.sale_cancellations(sale_id,owner_id,actor_id,reason) values(sale,owner,actor,btrim(reason));
 update lagrita_private.sale_sync_queue set state='cancelled',last_error=null,updated_at=clock_timestamp() where sale_id=sale;
 insert into lagrita.audit_logs(actor_id,action,entity_id,detail) values(actor,'sale.cancelled',sale,jsonb_build_object('reason',btrim(reason),'was_synced',existing.id is not null,'owner_id',owner));
 return jsonb_build_object('state','cancelled','reason',btrim(reason));
end $$;

create function lagrita_private.prevent_cancelled_sale() returns trigger language plpgsql set search_path='' as $$
begin
 if exists(select 1 from lagrita_private.sale_cancellations where sale_id=new.id) then raise exception 'Operación anulada por administración. No debe volver a sincronizarse'; end if;
 return new;
end $$;
create trigger prevent_cancelled_sale before insert on lagrita.sales for each row execute function lagrita_private.prevent_cancelled_sale();
create function lagrita_private.resolve_sale_sync_queue() returns trigger language plpgsql set search_path='' as $$
begin
 update lagrita_private.sale_sync_queue set state='synced',payload='{}'::jsonb,receipt='{}'::jsonb,last_error=null,updated_at=clock_timestamp() where sale_id=new.id;
 return new;
end $$;
create trigger resolve_sale_sync_queue after insert on lagrita.sales for each row execute function lagrita_private.resolve_sale_sync_queue();

-- Conserva las excepciones de recuperación si todavía están presentes.
do $migration$
declare definition text; old text:='then raise exception ''Pago inválido''; end if;'; replacement text;
begin
 definition:=pg_get_functiondef('lagrita.confirm_sale(jsonb)'::regprocedure);
 replacement:=$body$then
  if applied_rate is null then raise exception 'Pago inválido: falta una tasa válida para %',currency; end if;
  if amount is null or amount<=0 then raise exception 'Pago inválido: el importe recibido debe ser mayor que cero'; end if;
  if change_given<0 or change_given>=amount then raise exception 'Pago inválido: el cambio debe ser positivo o cero y menor que lo recibido'; end if;
  if amount<>round(amount,case when currency='COP' then 0 else 2 end) or change_given<>round(change_given,case when currency='COP' then 0 else 2 end) then raise exception 'Pago inválido: revisa los decimales de %',currency; end if;
  if method is null or not(method=any(g.methods)) then raise exception 'Pago inválido: el método % no pertenece a la autorización original del comprobante',method; end if;
  if not g.payment_rules and method<>'cash' and change_given<>0 then raise exception 'Pago inválido: la autorización original no permite cambio en este método electrónico. Solicita revisión a administración'; end if;
  raise exception 'Pago inválido: el método % no está permitido en %. Solicita revisión o anulación a administración',method,currency;
 end if;$body$;
 if position(old in definition)=0 then raise exception 'La validación de pagos cambió; revisar migración 014'; end if;
 execute replace(definition,old,replacement);
 -- Una caja con pendientes conocidos de un turno anterior no abre uno nuevo.
 definition:=pg_get_functiondef('lagrita.open_register_shift(uuid)'::regprocedure);
 old:='insert into lagrita.register_shifts(id,register_no,cashier_id,cashier_name)';
 if position(old in definition)=0 then raise exception 'La apertura de turno cambió; revisar migración 014'; end if;
 execute replace(definition,old,$body$if exists(select 1 from lagrita_private.sale_sync_queue where register_no=box and state='pending') then
  raise exception 'La caja tiene operaciones pendientes comunicadas por otro equipo. Sincroniza o anula con administración antes de abrir otro turno';
 end if;
 insert into lagrita.register_shifts(id,register_no,cashier_id,cashier_name)$body$);
 -- Bloquea el cierre desde cualquier equipo cuando hay pendientes comunicados.
 definition:=pg_get_functiondef('lagrita.close_register_shift(uuid)'::regprocedure);
 old:='update lagrita.register_shifts set ended_at';
 if position(old in definition)=0 then raise exception 'El cierre de turno cambió; revisar migración 014'; end if;
 execute replace(definition,old,$body$if exists(select 1 from lagrita_private.sale_sync_queue where shift_id=shift and state='pending') then
  raise exception 'Este turno tiene operaciones pendientes en uno o más equipos. Sincronízalas o solicita su anulación antes de cerrar';
 end if;
 update lagrita.register_shifts set ended_at$body$);
 -- El historial de turnos expone los bloqueos conocidos y el equipo que los comunica.
 definition:=pg_get_functiondef('lagrita.register_shift_day(date)'::regprocedure);
 old:='c.revision is not null and c.summary <> lagrita_private.shift_summary(s.id) as changed';
 if position(old in definition)=0 then raise exception 'La consulta de turnos cambió; revisar migración 014'; end if;
 execute replace(definition,old,old||$body$,
 (select count(*) from lagrita_private.sale_sync_queue q where q.shift_id=s.id and q.state='pending') as pending_count,
 (select string_agg(distinct q.device_label,', ') from lagrita_private.sale_sync_queue q where q.shift_id=s.id and q.state='pending') as pending_devices$body$);
 -- Publica el indicador de disponibilidad para una actualización compatible.
 definition:=pg_get_functiondef('lagrita.catalog()'::regprocedure);
 old:='''payment_rules_enabled'',true';
 if position(old in definition)=0 then raise exception 'El catálogo cambió; revisar migración 014'; end if;
 execute replace(definition,old,'''payment_rules_enabled'',true,''sync_controls_enabled'',true');
end $migration$;

revoke all on lagrita_private.sale_sync_queue,lagrita_private.sale_cancellations from public,anon,authenticated;
revoke execute on function lagrita_private.prevent_cancelled_sale(),lagrita_private.resolve_sale_sync_queue() from public,anon,authenticated;
revoke execute on function lagrita.report_pending_sales(uuid,text,jsonb),lagrita.pending_sale_records(),lagrita.cancel_sale_operation(uuid,text) from public,anon;
grant execute on function lagrita.report_pending_sales(uuid,text,jsonb),lagrita.pending_sale_records(),lagrita.cancel_sale_operation(uuid,text) to authenticated;
notify pgrst,'reload schema';

-- ===== 202612140015_cajeras_sin_montos.sql =====
-- Las cajeras ya no reciben importes en los cierres ni en los paneles de caja.
-- Solo administración ve cobros, totales, descuentos y subtotales. Las cajeras
-- conservan la cantidad de ventas, las unidades y los productos vendidos.
-- Las funciones originales pasan al esquema privado y se publican envolturas
-- que recortan el resumen cuando quien consulta no es administrador.

create function lagrita_private.cashier_summary(summary jsonb) returns jsonb
language sql immutable set search_path = '' as $$
  select case when summary is null or jsonb_typeof(summary) <> 'object' then summary else jsonb_build_object(
    'sales', coalesce(summary->'sales', '0'::jsonb),
    'units', coalesce(summary->'units', '0'::jsonb),
    'products', coalesce((select jsonb_agg(p - 'subtotal' order by n)
      from jsonb_array_elements(case when jsonb_typeof(summary->'products') = 'array' then summary->'products' else '[]'::jsonb end) with ordinality x(p, n)), '[]'::jsonb)
  ) end
$$;

create function lagrita_private.cashier_entries(entries jsonb) returns jsonb
language sql immutable set search_path = '' as $$
  select case when entries is null or jsonb_typeof(entries) <> 'array' then entries else coalesce((
    select jsonb_agg(
      case when jsonb_typeof(e) <> 'object' then e else
        e || (case when e ? 'summary' then jsonb_build_object('summary', lagrita_private.cashier_summary(e->'summary')) else '{}'::jsonb end)
          || (case when jsonb_typeof(e->'closure') = 'object' then jsonb_build_object('closure',
               (e->'closure') || jsonb_build_object('summary', lagrita_private.cashier_summary(e->'closure'->'summary'))) else '{}'::jsonb end)
      end order by n)
    from jsonb_array_elements(entries) with ordinality x(e, n)), '[]'::jsonb) end
$$;

alter function lagrita.register_shift_day(date) rename to register_shift_day_full;
alter function lagrita.register_shift_day_full(date) set schema lagrita_private;
alter function lagrita.register_day(date) rename to register_day_full;
alter function lagrita.register_day_full(date) set schema lagrita_private;
alter function lagrita.register_overview() rename to register_overview_full;
alter function lagrita.register_overview_full() set schema lagrita_private;

create function lagrita.register_shift_day(report_day date) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare result jsonb := lagrita_private.register_shift_day_full(report_day);
begin
  return case when lagrita_private.app_role() = 'admin' then result else lagrita_private.cashier_entries(result) end;
end $$;

create function lagrita.register_day(report_day date) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare result jsonb := lagrita_private.register_day_full(report_day);
begin
  return case when lagrita_private.app_role() = 'admin' then result else lagrita_private.cashier_entries(result) end;
end $$;

create function lagrita.register_overview() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare result jsonb := lagrita_private.register_overview_full();
begin
  return case when lagrita_private.app_role() = 'admin' then result else lagrita_private.cashier_entries(result) end;
end $$;

revoke execute on function lagrita_private.cashier_summary(jsonb), lagrita_private.cashier_entries(jsonb),
  lagrita_private.register_shift_day_full(date), lagrita_private.register_day_full(date), lagrita_private.register_overview_full()
  from public, anon, authenticated;
revoke execute on function lagrita.register_shift_day(date), lagrita.register_day(date), lagrita.register_overview() from public, anon;
grant execute on function lagrita.register_shift_day(date), lagrita.register_day(date), lagrita.register_overview() to authenticated;

notify pgrst, 'reload schema';

-- ===== 202612150016_existencias_desde_archivo.sql =====
-- 016: existencias diarias desde el archivo del sistema principal.
-- Solo actúa en farmacias con control de existencias (Farmacia Jauregui). En FarmaWorld,
-- que trabaja sin existencias, la función rechaza cualquier llamada y no cambia nada.
-- Cada producto del archivo queda con la existencia indicada; la diferencia se registra
-- como un ajuste auditado. Los productos que no están en el archivo no se tocan.

create function lagrita.sync_stock(import_id uuid, filename text, rows jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := lagrita_private.require_role(true);
  previous lagrita.inventory_imports;
  r jsonb;
  p lagrita.products;
  target integer;
  changed integer := 0;
  unchanged integer := 0;
  missing integer := 0;
  result jsonb;
begin
  if not coalesce((select stock_tracking from lagrita.settings where id), false) then
    raise exception 'Esta farmacia trabaja sin control de existencias';
  end if;
  if import_id is null or coalesce(jsonb_typeof(rows),'') <> 'array' or jsonb_array_length(rows) not between 1 and 5000 then
    raise exception 'Envía entre 1 y 5000 existencias por lote';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(import_id::text,1));
  select * into previous from lagrita.inventory_imports where id = import_id;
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
    select * into p from lagrita.products where code = upper(btrim(r->>'code')) for update;
    if p.id is null then missing := missing + 1; continue; end if;
    if p.stock = target then unchanged := unchanged + 1; continue; end if;
    update lagrita.products set stock = target, updated_at = clock_timestamp() where id = p.id;
    insert into lagrita.inventory_movements(product_id,actor_id,kind,delta,stock_after,note)
      values(p.id,actor,'adjustment',target - p.stock,target,left('Existencia del archivo ' || coalesce(filename,''),500));
    changed := changed + 1;
  end loop;
  -- Las ventas que dejaron saldo negativo ya no requieren conciliación si el archivo lo corrigió.
  update lagrita.sales s set reconciliation = false
    where s.reconciliation and not exists (
      select 1 from lagrita.sale_items i join lagrita.products x on x.id = i.product_id
      where i.sale_id = s.id and (x.stock < 0 or not x.active));
  result := jsonb_build_object('created',0,'updated',changed,'stock_updated',changed,'unchanged',unchanged,'missing',missing);
  insert into lagrita.inventory_imports(id,filename,actor_id,summary,payload)
    values(import_id,left(filename,255),actor,result,rows);
  insert into lagrita.audit_logs(actor_id,action,entity_id,detail) values(actor,'inventory.stock_sync',import_id,result);
  return result;
end $$;

revoke execute on function lagrita.sync_stock(uuid,text,jsonb) from public, anon;
grant execute on function lagrita.sync_stock(uuid,text,jsonb) to authenticated;

notify pgrst, 'reload schema';

-- ===== 202612290017_tasa_cajeras.sql =====
-- 017: cualquier usuario activo (administración o cajera) puede registrar la tasa del día.
-- Cada farmacia guarda su propia tasa en su esquema (la versión de Jauregui se genera con scripts/sucursal-sql.mjs).
-- Las demás cajas de la misma farmacia la reciben en su próxima sincronización (cada 45 s con conexión).
-- La tasa queda firmada con el usuario que la registró. No toca tasas, ventas ni precios existentes.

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

notify pgrst, 'reload schema';

-- ===== 202612300018_cajeras_agregan_productos.sql =====
-- 018: las cajeras pueden agregar productos nuevos al catálogo (solo nombre y precio de venta en USD).
-- Se activa por farmacia con settings.cashier_products: encendido en FarmaWorld, que no lleva existencias,
-- y apagado en las farmacias que sí las llevan (Jauregui). La administración siempre puede usarlo.
-- Las cajeras no editan ni desactivan productos existentes ni cambian precios. No toca ventas ni precios actuales.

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

notify pgrst, 'reload schema';

-- ===== Ajustes de Farmacia Jauregui =====
update lagrita.settings set stock_tracking = true, cashier_products = false where id;
commit;

notify pgrst, 'reload schema';
