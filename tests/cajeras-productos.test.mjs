import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { outputs } from "../scripts/sucursal-sql.mjs";

const fwAdmin = "11111111-1111-4111-8111-111111111111", fwCashier = "22222222-2222-4222-8222-222222222222";
const lgAdmin = "66666666-6666-4666-8666-666666666666", lgCashier = "77777777-7777-4777-8777-777777777777";

test("en FarmaWorld las cajeras agregan productos; en Jauregui solo la administración", async (t) => {
  const db = await PGlite.create();
  t.after(() => db.close());
  await db.exec(`create role anon; create role authenticated; create role service_role; create schema auth;
    create table auth.users(id uuid primary key, email text unique);
    create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
    grant usage on schema auth to authenticated;
    insert into auth.users values('${fwAdmin}','a@fw.test'),('${fwCashier}','c@fw.test'),('${lgAdmin}','a@lg.test'),('${lgCashier}','c@lg.test');`);
  const dir = new URL("../supabase/migrations/", import.meta.url);
  for (const name of (await readdir(dir)).sort()) await db.exec(await readFile(new URL(name, dir), "utf8"));
  await db.exec((await outputs())["sucursales/lagrita.sql"].replace("notify pgrst, 'reload schema';", ""));
  await db.exec(`insert into public.profiles(id,username,role) values('${fwAdmin}','retencionesfcia','admin'),('${fwCashier}','caja1','cashier');
    insert into lagrita.profiles(id,username,role) values('${lgAdmin}','administrador','admin'),('${lgCashier}','caja1','cashier');
    insert into public.products(code,name,price) values('X1','Acetaminofén 500mg x 10 tab',1);`);
  // El archivo para producción se ejecuta sobre la base ya instalada (y se puede repetir).
  const apply = await readFile(new URL("../supabase/aplicar/018_cajeras_agregan_productos.sql", import.meta.url), "utf8");
  await db.exec(apply);
  const flags = (await db.exec(apply)).at(-1).rows;
  assert.deepEqual(flags, [{ farmacia: "FarmaWorld", cajeras_agregan_productos: true }, { farmacia: "Jauregui", cajeras_agregan_productos: false }]);

  const as = async (id) => { await db.exec("reset role"); await db.query("select set_config('request.jwt.claim.sub',$1,false)", [id]); await db.exec("set role authenticated"); };
  const rpc = async (expr, args = []) => (await db.query("select " + expr + " as r", args)).rows[0].r;

  await as(fwCashier);
  const added = await rpc("public.add_product($1,$2)", ["  Loratadina 10mg   x 10 tab ", "2.35"]);
  assert.equal(added.name, "Loratadina 10mg x 10 tab");
  assert.match(added.code, /^FW-[0-9A-F]{10}$/);
  const catalog = await rpc("public.catalog()");
  const product = catalog.products.find((p) => p.id === added.id);
  assert.ok(product && product.price_id && Number(product.price) === 2.35, "la cajera lo ve en el catálogo, listo para vender");
  assert.equal(catalog.settings.cashier_products, true);
  await assert.rejects(rpc("public.add_product($1,$2)", ["ACETAMINOFEN 500MG X 10 TAB", "1"]), /Ya existe un producto con ese nombre: Acetaminofén 500mg x 10 tab/);
  await assert.rejects(rpc("public.add_product($1,$2)", ["Producto sin precio", "0"]), /precio de venta/);
  await assert.rejects(rpc("public.add_product($1,$2)", ["Producto caro", "1.234"]), /precio de venta/);
  await assert.rejects(rpc("public.add_product($1,$2)", ["ab", "1"]), /nombre del producto/);
  // La cajera sigue sin poder editar productos ni importar.
  await assert.rejects(rpc("public.save_simple_product($1)", [{ id: added.id, name: "Otro nombre", net_cost: "1", expected_markup: 25 }]), /no autorizada/);
  await as(fwAdmin);
  assert.equal(await rpc("(select action from public.audit_logs where entity_id = $1 and action = 'product.add')", [added.id]), "product.add");

  await as(lgCashier);
  await assert.rejects(rpc("lagrita.add_product($1,$2)", ["Producto de caja", "1"]), /no autorizada/);
  await assert.rejects(rpc("public.add_product($1,$2)", ["Producto ajeno", "1"]), /no autorizada|permission denied/);
  await as(lgAdmin);
  assert.ok((await rpc("lagrita.add_product($1,$2)", ["Producto de Jauregui", "3"])).id, "la administración de Jauregui sí puede");
  assert.equal(await rpc("(select count(*)::int from public.products where name = 'Producto de Jauregui')"), 0);
});
