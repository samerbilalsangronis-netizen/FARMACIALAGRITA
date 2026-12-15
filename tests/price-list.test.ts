import { test } from "node:test";
import assert from "node:assert/strict";
import { priceListPdf, priceRows } from "../src/lib/price-list.ts";
import type { Product, Rate } from "../src/lib/domain.ts";

const product = (code: string, name: string, price: number | null, stock = 1, active = true) =>
  ({ id: code, code, name, price, stock, active, barcode: "7590000000" + code, category: "2", price_id: null, ingredient: "", strength: "", presentation: "",
    laboratory: "", min_stock: 0, batch: null, expiration: null, updated_at: "" }) as Product;
const rate: Rate = { id: "r", ves: 939.56, cop: 3298, created_at: "2026-12-15T12:00:00Z" };

test("convierte el precio en USD a bolívares y pesos con la tasa del día, en orden alfabético", () => {
  const rows = priceRows([product("2", "OMEPRAZOL", 6.82, 0), product("1", "acetaminofen", 4.87), product("3", "SIN PRECIO", null), product("4", "INACTIVO", 2, 1, false)], rate);
  assert.deepEqual(rows.map((r) => [r.code, r.bs, r.usd, r.cop]), [["1", "4575.66", "4.87", "16061.26"], ["2", "6407.80", "6.82", "22492.36"]]);
  assert.deepEqual(priceRows([product("2", "OMEPRAZOL", 6.82, 0), product("1", "ACETAMINOFEN", 4.87)], rate, true).map((r) => r.code), ["1"]);
});

test("pagina la lista con 2.000 artículos", async () => {
  const many = Array.from({ length: 2000 }, (_, i) => product(String(100000 + i), "PRODUCTO DE PRUEBA CON UN NOMBRE MUY LARGO QUE NO CABE EN LA COLUMNA " + i, 1 + i / 100, i % 7));
  const pdf = await priceListPdf({ rows: priceRows(many, rate), rate, pharmacy: "Farmacia Jauregui", stock: true, issuedAt: new Date("2026-12-15T12:30:00Z") });
  assert.equal(pdf.getNumberOfPages(), Math.ceil(2000 / 55));
  if (process.env.PRICE_LIST_SAMPLE) {
    const sample = await priceListPdf({ rows: priceRows(many.slice(0, 80), rate), rate, pharmacy: "Farmacia Jauregui", stock: true, issuedAt: new Date() });
    (await import("node:fs")).writeFileSync(process.env.PRICE_LIST_SAMPLE, Buffer.from(sample.output("arraybuffer")));
  }
});
