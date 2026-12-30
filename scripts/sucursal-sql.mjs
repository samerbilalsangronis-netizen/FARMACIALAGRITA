// Genera el SQL de una sucursal que comparte el proyecto de Supabase con FarmaWorld.
// Cada sucursal tiene su propio esquema (tablas, funciones, perfiles, ventas y catálogo)
// y su esquema privado. Las migraciones de public se traducen sin modificarlas.
//
//   node scripts/sucursal-sql.mjs                 → regenera supabase/sucursales/*.sql
//   node scripts/sucursal-sql.mjs --check         → falla si los archivos no están al día
//   node scripts/sucursal-sql.mjs lagrita ARCHIVO → imprime una migración nueva traducida
import { readFile, readdir, writeFile, mkdir } from "node:fs/promises";

const root = new URL("../supabase/", import.meta.url);
export const branches = { lagrita: "Farmacia Jauregui" };
// Ajustes propios de cada sucursal, aplicados al final de su instalación.
const branchSetup = {
  // Jauregui lleva el inventario completo con existencias, que se actualizan a diario
  // con el archivo de su sistema principal (función sync_stock).
  lagrita: "update lagrita.settings set stock_tracking = true, cashier_products = false where id;",
};
// Nombres de las cuentas de caja de cada sucursal (usuario + número de caja).
const cashierPrefix = { lagrita: "caja" };

export function translate(sql, schema) {
  return sql
    .replace(/\bpublic\./g, schema + ".")
    .replace(/\bprivate\./g, schema + "_private.")
    .replace(/\bschema (if not exists )?private\b/g, "schema $1" + schema + "_private")
    .replace(/farmacia\.dominio_acceso/g, "farmacia." + schema + "_dominio_acceso")
    .replace(/(Indica el dominio de acceso de )FarmaWorld/g, "$1" + branches[schema]);
}

const withoutTransaction = (sql) => sql.replace(/^\s*(begin|commit);\s*$/gim, "");

export async function schemaSql(schema) {
  const migrations = (await readdir(new URL("migrations/", root))).filter((name) => name.endsWith(".sql")).sort();
  const parts = [];
  for (const name of migrations) {
    const sql = await readFile(new URL("migrations/" + name, root), "utf8");
    parts.push(`-- ===== ${name} =====\n` + withoutTransaction(translate(sql, schema)).trim() + "\n");
  }
  return `-- ${branches[schema]}: esquema independiente dentro del mismo proyecto de Supabase.
-- ARCHIVO GENERADO por scripts/sucursal-sql.mjs a partir de supabase/migrations. No lo edites a mano.
-- Ejecútalo UNA sola vez en SQL Editor. No modifica el esquema public ni los datos de FarmaWorld.
-- Después agrega "${schema}" en Project Settings → Data API → Exposed schemas.
begin;

do $$ begin
  if exists (select 1 from pg_namespace where nspname in ('${schema}', '${schema}_private')) then
    raise exception 'El esquema ${schema} ya existe. Este script se ejecuta una sola vez.';
  end if;
end $$;

-- Mismos privilegios base que Supabase asigna al esquema public. Las migraciones los restringen después.
create schema ${schema};
grant usage on schema ${schema} to anon, authenticated, service_role;
alter default privileges in schema ${schema} grant all on tables to anon, authenticated, service_role;
alter default privileges in schema ${schema} grant all on functions to anon, authenticated, service_role;
alter default privileges in schema ${schema} grant all on sequences to anon, authenticated, service_role;

${parts.join("\n")}
-- ===== Ajustes de ${branches[schema]} =====
${branchSetup[schema] ?? ""}
commit;

notify pgrst, 'reload schema';
`;
}

export async function cashiersSql(schema) {
  const sql = await readFile(new URL("configurar_cajas.sql", root), "utf8");
  return translate(sql, schema)
    .replace(/^-- Ejecuta 202611100006_cajas\.sql primero\.\n/, `-- ${branches[schema]}. Ejecuta primero supabase/sucursales/${schema}.sql.\n`)
    .replace("acceso de FarmaWorld", "acceso de " + branches[schema])
    .replace("con el valor de SUPABASE_LOGIN_DOMAIN", "con el dominio de acceso de " + branches[schema])
    .replace("usuario := 'cajera' || caja;", "usuario := '" + (cashierPrefix[schema] ?? "cajera") + "' || caja;")
    .replace("Crea cajera1, cajera2 y cajera3", "Crea " + [1, 2, 3].map((n) => (cashierPrefix[schema] ?? "cajera") + n).join(", ").replace(/, (\w+)$/, " y $1"));
}

export async function outputs() {
  const files = {};
  for (const schema of Object.keys(branches)) {
    files[`sucursales/${schema}.sql`] = await schemaSql(schema);
    files[`sucursales/${schema}_configurar_cajas.sql`] = await cashiersSql(schema);
  }
  return files;
}

if (import.meta.url === new URL(process.argv[1], "file:").href) {
  const [arg, file] = process.argv.slice(2);
  if (arg && arg !== "--check") {
    if (!branches[arg] || !file) throw new Error("Uso: node scripts/sucursal-sql.mjs lagrita supabase/migrations/ARCHIVO.sql");
    process.stdout.write(translate(await readFile(file, "utf8"), arg));
  } else {
    await mkdir(new URL("sucursales/", root), { recursive: true });
    for (const [name, content] of Object.entries(await outputs())) {
      const target = new URL(name, root);
      if (arg === "--check") {
        const current = await readFile(target, "utf8").catch(() => "");
        if (current !== content) { console.error("Desactualizado: supabase/" + name); process.exitCode = 1; }
      } else await writeFile(target, content);
    }
  }
}
