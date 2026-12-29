import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { outputs } from "../scripts/sucursal-sql.mjs";

const fwAdmin = "11111111-1111-4111-8111-111111111111", fwCashier = "22222222-2222-4222-8222-222222222222";
const lgAdmin = "66666666-6666-4666-8666-666666666666", lgCashier = "77777777-7777-4777-8777-777777777777";

test("cualquier cajera registra la tasa del día y cada farmacia conserva la suya", async (t) => {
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
    insert into lagrita.profiles(id,username,role) values('${lgAdmin}','administrador','admin'),('${lgCashier}','caja1','cashier');`);
  // El archivo para producción se puede ejecutar sobre una base ya instalada, y repetir.
  const apply = await readFile(new URL("../supabase/aplicar/017_tasa_cajeras_ambas_farmacias.sql", import.meta.url), "utf8");
  await db.exec(apply); await db.exec(apply);

  const as = async (id) => { await db.exec("reset role"); await db.query("select set_config('request.jwt.claim.sub',$1,false)", [id]); await db.exec("set role authenticated"); };
  const rpc = async (expr) => (await db.query("select " + expr + " as r")).rows[0].r;

  await as(fwCashier);
  await rpc("public.set_rate(512.5,3950,'')");
  assert.deepEqual(await rpc("jsonb_build_object('ves',(public.catalog()->'rate'->>'ves')::numeric::float8,'note',public.catalog()->'rate'->>'note')"), { ves: 512.5, note: "Registrada por caja1" });
  await as(fwAdmin);
  assert.equal(await rpc("(public.catalog()->'rate'->>'ves')::float8"), 512.5, "la administración ve la tasa que puso la cajera");

  await as(lgCashier);
  assert.equal(await rpc("lagrita.catalog()->'rate'"), null, "la tasa de FarmaWorld no aparece en Jauregui");
  await rpc("lagrita.set_rate(520,4000,'Tasa BCV')");
  assert.equal(await rpc("lagrita.catalog()->'rate'->>'note'"), "Tasa BCV");
  await as(fwCashier);
  assert.equal(await rpc("(public.catalog()->'rate'->>'ves')::float8"), 512.5, "Jauregui no cambia la tasa de FarmaWorld");
  // Una cajera de una farmacia no puede tocar la tasa de la otra.
  await assert.rejects(rpc("lagrita.set_rate(1,1,'')"), /no autorizada|permission denied/);
  await assert.rejects(rpc("public.set_rate(0,4000,'')"), /tasas positivas/);
  await db.exec("reset role"); await db.query("select set_config('request.jwt.claim.sub','',false)"); await db.exec("set role anon");
  await assert.rejects(rpc("public.set_rate(1,1,'')"), /permission denied|no autorizada/);
});
