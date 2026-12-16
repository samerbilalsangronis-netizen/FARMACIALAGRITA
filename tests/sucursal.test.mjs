import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { outputs } from "../scripts/sucursal-sql.mjs";

const fwAdmin = "11111111-1111-4111-8111-111111111111";
const fwCashier = "22222222-2222-4222-8222-222222222222";
const lgAdmin = "66666666-6666-4666-8666-666666666666";
const lgCashier = "77777777-7777-4777-8777-777777777777";

test("los archivos generados de la sucursal están al día", async () => {
  for (const [name, content] of Object.entries(await outputs())) {
    assert.equal(await readFile(new URL("../supabase/" + name, import.meta.url), "utf8"), content,
      "Ejecuta node scripts/sucursal-sql.mjs para actualizar supabase/" + name);
  }
});

test("La Grita y FarmaWorld comparten Supabase con datos, usuarios y permisos separados", async (t) => {
  const db = await PGlite.create();
  t.after(() => db.close());
  await db.exec(`create role anon; create role authenticated; create role service_role; create schema auth;
    create table auth.users(id uuid primary key, email text unique);
    create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
    grant usage on schema auth to authenticated;
    insert into auth.users values('${fwAdmin}','administrador@fw.test'),('${fwCashier}','cajera1@fw.test'),
      ('${lgAdmin}','administrador@jauregui.fw.test'),('${lgCashier}','caja1@jauregui.fw.test'),
      (gen_random_uuid(),'caja2@jauregui.fw.test'),(gen_random_uuid(),'caja3@jauregui.fw.test');`);
  const dir = new URL("../supabase/migrations/", import.meta.url);
  for (const name of (await readdir(dir)).sort()) await db.exec(await readFile(new URL(name, dir), "utf8"));
  await db.exec(`insert into public.profiles(id,username,role) values('${fwAdmin}','administrador','admin');
    insert into public.products(code,name) values('FW-1','Producto de FarmaWorld');`);
  const before = (await db.query("select count(*)::int n from public.products")).rows[0].n;

  const files = await outputs();
  await db.exec(files["sucursales/lagrita.sql"].replace("notify pgrst, 'reload schema';", ""));
  await assert.rejects(db.exec(files["sucursales/lagrita.sql"]), /ya existe/);
  await db.exec("rollback");
  assert.equal((await db.query("select count(*)::int n from public.products")).rows[0].n, before);
  await db.exec(`insert into lagrita.profiles(id,username,role) values('${lgAdmin}','administrador','admin')`);
  await db.exec(files["sucursales/lagrita_configurar_cajas.sql"].replace("= '';", "= 'jauregui.fw.test';"));

  const as = async (id) => { await db.exec("reset role"); await db.query("select set_config('request.jwt.claim.sub',$1,false)", [id]); await db.exec("set role authenticated"); };
  const rpc = async (expr, args = []) => (await db.query("select " + expr + " as r", args)).rows[0].r;

  await as(lgAdmin);
  let catalog = await rpc("lagrita.catalog()");
  assert.equal(catalog.products.length, 0, "La Grita empieza sin el inventario de FarmaWorld");
  assert.equal(catalog.settings.pharmacy_name, "Farmacia La Grita");
  assert.equal(catalog.settings.stock_tracking, true, "Jauregui lleva existencias");
  const product = await rpc("lagrita.save_simple_product($1)", [{ name: "Producto de La Grita", net_cost: "4", expected_markup: 25 }]);
  await rpc("lagrita.set_rate(250,4000,'Prueba')");
  // Importación diaria: productos del listado y luego existencias absolutas desde el mismo archivo.
  const listing = [{ data: { code: "105234", name: "HONG-SAN CREMA VAG X 30 G", price: "4.87", stock: "2", barcode: "7592074004853", category: "411" }, expected: null }];
  assert.deepEqual(await rpc("lagrita.import_products($1,$2,$3)", [crypto.randomUUID(), "listado.pdf", listing]), { created: 1, updated: 0 });
  assert.equal(await rpc("(select stock from lagrita.products where code = '105234')"), 2);
  const syncId = crypto.randomUUID();
  const stockRows = [{ code: "105234", stock: "5" }, { code: "NO-EXISTE", stock: "1" }];
  const synced = await rpc("lagrita.sync_stock($1,$2,$3)", [syncId, "listado.pdf", stockRows]);
  assert.equal(synced.stock_updated, 1); assert.equal(synced.missing, 1);
  assert.deepEqual(await rpc("lagrita.sync_stock($1,$2,$3)", [syncId, "listado.pdf", stockRows]), synced, "reintento idempotente");
  assert.equal(await rpc("(select stock from lagrita.products where code = '105234')"), 5);
  assert.equal(await rpc("(select count(*)::int from lagrita.inventory_movements where kind = 'adjustment' and delta = 3)"), 1);
  await assert.rejects(rpc("lagrita.sync_stock($1,$2,$3)", [crypto.randomUUID(), "x", [{ code: "105234", stock: "-1" }]]), /Existencia inválida/);
  // Subir el Excel otra vez actualiza lo que hay, nunca duplica.
  const count = () => rpc("(select count(*)::int from lagrita.products where code = '105234')");
  const movements = () => rpc("(select count(*)::int from lagrita.inventory_movements)");
  const movementsBefore = await movements();
  const again = await rpc("lagrita.sync_stock($1,$2,$3)", [crypto.randomUUID(), "LISTA_PRECIO_2.xlsx", [{ code: "105234", stock: "5" }]]);
  assert.equal(again.stock_updated, 0, "misma existencia: no se toca"); assert.equal(await movements(), movementsBefore, "sin movimientos repetidos");
  // Aunque el equipo tuviera el catálogo viejo y mandara el artículo como nuevo, la base lo rechaza en vez de duplicarlo.
  await assert.rejects(rpc("lagrita.import_products($1,$2,$3)", [crypto.randomUUID(), "LISTA_PRECIO_2.xlsx", listing]), /cambió después de la revisión/);
  assert.equal(await count(), 1);
  // Al día siguiente: cambia el precio y la existencia del mismo artículo; se actualiza el mismo producto.
  const stamp = await rpc("(select updated_at from lagrita.products where code = '105234')");
  assert.deepEqual(await rpc("lagrita.import_products($1,$2,$3)", [crypto.randomUUID(), "LISTA_PRECIO_3.xlsx",
    [{ data: { code: "105234", name: "HONG-SAN CREMA VAG X 30 G", price: "5.10" }, expected: stamp }]]), { created: 0, updated: 1 });
  await rpc("lagrita.sync_stock($1,$2,$3)", [crypto.randomUUID(), "LISTA_PRECIO_3.xlsx", [{ code: "105234", stock: "9" }]]);
  assert.equal(await count(), 1);
  assert.deepEqual(await rpc("(select jsonb_build_object('price', price::text, 'stock', stock) from lagrita.products where code = '105234')"), { price: "5.10", stock: 9 });
  // Una cuenta de una farmacia no tiene perfil ni permisos en la otra.
  await assert.rejects(rpc("public.catalog()"));
  const visible = await db.query("select count(*)::int n from public.products").then((r) => r.rows[0].n, () => 0);
  assert.equal(visible, 0, "La Grita no ve el catálogo de FarmaWorld");

  await as(lgCashier);
  assert.equal(await rpc("(select register_no from lagrita.profiles where id = auth.uid())"), 1);
  const shift = crypto.randomUUID();
  await rpc("lagrita.open_register_shift($1)", [shift]);
  const grant = await rpc("lagrita.authorize_device()");
  const item = grant.catalog.products.find((p) => p.id === product);
  assert.equal(item.price, 5);
  const sale = { id: crypto.randomUUID(), grant_id: grant.id, occurred_at: new Date().toISOString(), rate_id: grant.catalog.rate.id, customer_id: null,
    stale_confirmed: false, discount: "0", items: [{ product_id: product, price_id: item.price_id, quantity: 2 }],
    payments: [{ method: "cash", currency: "USD", amount: "10", change_amount: "0" }] };
  await rpc("lagrita.confirm_sale($1)", [sale]);
  assert.equal(await rpc("lagrita.close_register_shift($1)", [shift]), 1);
  const day = new Date().toLocaleDateString("en-CA", { timeZone: "America/Caracas" });
  const [turn] = await rpc("lagrita.register_shift_day($1)", [day]);
  assert.equal(turn.summary.units, 2);
  assert.equal("usd" in turn.summary || "usd" in turn.closure.summary || "payments" in turn.summary, false);
  await assert.rejects(rpc("public.authorize_device()"));

  await as(fwAdmin);
  catalog = await rpc("public.catalog()");
  assert.deepEqual(catalog.products.map((p) => p.code), ["FW-1"]);
  assert.equal(await rpc("(select count(*)::int from public.sales)"), 0);
  await assert.rejects(rpc("lagrita.catalog()"));
  await assert.rejects(rpc("public.sync_stock($1,$2,$3)", [crypto.randomUUID(), "x", [{ code: "FW-1", stock: "3" }]]), /sin control de existencias/);

  await db.exec("reset role");
  assert.equal(await rpc("(select count(*)::int from lagrita.sales)"), 1);
  assert.equal(await rpc("(select count(*)::int from public.sales)"), 0);
  assert.equal(await rpc("(select count(*)::int from lagrita_private.product_costs)"), 1);
});
