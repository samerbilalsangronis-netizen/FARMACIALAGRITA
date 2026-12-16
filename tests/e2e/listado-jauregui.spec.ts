import { expect, test } from "@playwright/test";
import { jsPDF } from "jspdf";

const userId = "8e9f0a1b-2c3d-4e4f-9a5b-6c7d8e9f0a1b";
const issuedAt = new Date().toISOString();
const profile = { id: userId, username: "administrador", role: "admin", active: true };
const user = { id: userId, aud: "authenticated", email: "administrador@jauregui.accounts.example.com", app_metadata: {}, user_metadata: {} };
const jwt = [Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url"),
  Buffer.from(JSON.stringify({ sub: userId, exp: Math.floor(Date.now() / 1000) + 7200 })).toString("base64url"), "fixture"].join(".");
const existing = { id: "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d", price_id: "1b2c3d4e-5f6a-4b7c-9d8e-0f1a2b3c4d5e", code: "105234", barcode: "7592074004853",
  name: "HONG-SAN CREMA VAG X 30 G", price: 4.5, stock: 7, min_stock: 0, presentation: "", strength: "", ingredient: "", category: "411", laboratory: "",
  batch: null, expiration: null, active: true, updated_at: issuedAt };
const catalog = {
  settings: { pharmacy_name: "Farmacia La Grita", address: "La Grita, Táchira", phone: "", offline_hours: 24, rate_hours: 24, stale_policy: "confirm", stock_tracking: true },
  rate: { id: "2c3d4e5f-6a7b-4c8d-9e0f-1a2b3c4d5e6f", ves: 939.56, cop: 3298, created_at: issuedAt },
  methods: [{ code: "cash", label: "Efectivo" }], products: [existing],
};

// PDF con el formato del «Listado de artículos» del sistema principal.
function listingPdf() {
  const pdf = new jsPDF();
  const x = [11, 25, 108, 122, 146, 156, 160, 186];
  const right = [false, false, true, true, true, true, false, false];
  pdf.setFontSize(10); pdf.text("LISTADO DE ARTICULOS AL: 15-12-2026 07:58:02", 55, 18);
  pdf.setFontSize(7);
  ["C. Art", "Descripcion", "PMVP", "USD", "COP", "Exist.", "Cod. Barra", "Clase"].forEach((h, i) => pdf.text(h, x[i] - (right[i] ? 8 : 0), 26));
  [["105234", "HONG-SAN CREMA VAG X 30 G", "4.575,66", "4,87", "16.060,57", "2", "7592074004853", "411"],
    ["103980", "AC PANTENE RESTAURACION 200 ML.", "6.408,55", "6,82", "22.494,01", "1", "7501006721294", "420002"]]
    .forEach((row, line) => row.forEach((value, i) => pdf.text(value, x[i], 32 + line * 5, right[i] ? { align: "right" } : undefined)));
  return Buffer.from(pdf.output("arraybuffer"));
}

test("Jauregui importa el listado en PDF con existencias del día y descarga la lista de precios", async ({ context, page }) => {
  const errors: string[] = [];
  const imported: unknown[] = [];
  const synced: unknown[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await context.route("**/api/login", (route) => route.fulfill({ json: { access_token: jwt, refresh_token: "refresh-fixture" } }));
  await context.route("https://supabase-fixture.example.com/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    let result: unknown = [];
    if (path === "/auth/v1/user") result = { user };
    if (path === "/rest/v1/profiles") result = profile;
    if (path.endsWith("/rpc/catalog")) result = catalog;
    if (path.endsWith("/rpc/import_products")) { imported.push(request.postDataJSON()); result = { created: 1, updated: 1 }; }
    if (path.endsWith("/rpc/sync_stock")) { synced.push(request.postDataJSON()); result = { created: 0, updated: 1, stock_updated: 1, unchanged: 0, missing: 0 }; }
    await route.fulfill({ json: result });
  });

  await page.goto("/");
  await page.getByRole("radio", { name: "Farmacia Jauregui" }).click();
  await page.getByLabel("Nombre de usuario").fill("administrador");
  await page.getByLabel("Contraseña").fill("prueba-ficticia");
  await page.getByRole("button", { name: "Ingresar", exact: true }).click();
  await page.getByRole("button", { name: "Inventario", exact: true }).click();

  await page.getByRole("button", { name: "Importar archivo" }).click();
  await page.getByLabel("Archivo de inventario").setInputFiles({ name: "listado.pdf", mimeType: "application/pdf", buffer: listingPdf() });
  await expect(page.getByText("2 artículos leídos de listado.pdf · listado al 15-12-2026 07:58:02")).toBeVisible();
  await expect(page.getByLabel("Código interno")).toHaveValue("0");
  await expect(page.getByLabel("Precio USD")).toHaveValue("3");
  await expect(page.getByRole("combobox", { name: "Existencias", exact: true })).toHaveValue("5");
  await page.getByRole("button", { name: "Continuar" }).click();
  await expect(page.getByLabel(/Actualizar existencias con las del archivo/)).toBeChecked();
  await expect(page.getByText("1 productos existentes cambiarán su existencia.")).toBeVisible();
  await expect(page.getByText("Existencia · 7 → 2")).toBeVisible();
  await page.getByRole("button", { name: "Continuar" }).click();
  await page.getByRole("button", { name: "Confirmar importación" }).click();
  await expect(page.getByText(/1 existencias actualizadas/)).toBeVisible();

  const [products] = imported as { rows: { data: Record<string, string>; expected: string | null }[] }[];
  expect(products.rows).toEqual([
    { data: { code: "105234", name: "HONG-SAN CREMA VAG X 30 G", price: "4.87" }, expected: issuedAt },
    { data: { code: "103980", name: "AC PANTENE RESTAURACION 200 ML.", price: "6.82", stock: "1", barcode: "7501006721294", category: "420002" }, expected: null },
  ]);
  expect((synced[0] as { rows: unknown }).rows).toEqual([{ code: "105234", stock: "2" }]);

  await page.getByRole("button", { name: "Lista de precios" }).click();
  const prices = page.getByRole("region", { name: "Lista de precios" });
  await expect(prices).toContainText("1 USD = 939,56 Bs. · 3.298,00 COP");
  const downloading = page.waitForEvent("download");
  await prices.getByRole("button", { name: "Descargar PDF" }).click();
  expect((await downloading).suggestedFilename()).toMatch(/^lista-de-precios-\d{4}-\d{2}-\d{2}\.pdf$/);
  expect(errors).toEqual([]);
});

// Excel con la misma forma que «LISTA_PRECIO_*.xlsx» del sistema principal: dos filas de título,
// precios como texto con coma, códigos de barra con espacio delante y solo artículos con existencia.
async function listingXlsx() {
  const XLSX = await import("xlsx");
  const sheet = XLSX.utils.aoa_to_sheet([
    ["FARMACIA DE PRUEBA"], ["LISTADO DE PRECIOS DE ARTICULOS AL: 13-12-2026 15:41:32"],
    ["Cód. Int.", "Descripción", "PMVP", "USD", "COP", "Existencia", "Cód. Barra", "Clase"],
    [105234, " HONG-SAN  CREMA VAG X 30 G", "4.575,66", "4,87", "16.060,57", 2, " 7592074004853", 411],
    [200001, "ACETAMINOFEN 500 MG X 10", "939,56", "1,00", "3.298,00", 12, " 7100314002110", 101],
    [200002, "ACETAMINOFEN 500 MG X 20", "1.879,12", "2,00", "6.596,00", 4, " 7100314002110", 101],
    [200003, "GASA ESTERIL", "469,78", "0,50", "1.649,00", 30, " ", 300],
  ]);
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, "Listado de Precios");
  return Buffer.from(XLSX.write(book, { type: "buffer", bookType: "xlsx" }));
}

test("Jauregui importa el Excel del sistema principal y deja en cero lo que no viene en el archivo", async ({ context, page }) => {
  const errors: string[] = [];
  const imported: { rows: { data: Record<string, string> }[] }[] = [];
  const synced: { rows: unknown[] }[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const sold = { ...existing, id: "3d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f6a", price_id: "4e5f6a7b-8c9d-4e0f-9a1b-2c3d4e5f6a7b", code: "300500",
    barcode: null, name: "JARABE AGOTADO", price: 3, stock: 3, category: "" };
  const withAbsent = { ...catalog, products: [{ ...existing, price: 4.87 }, sold] };
  await context.route("**/api/login", (route) => route.fulfill({ json: { access_token: jwt, refresh_token: "refresh-fixture" } }));
  await context.route("https://supabase-fixture.example.com/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    let result: unknown = [];
    if (path === "/auth/v1/user") result = { user };
    if (path === "/rest/v1/profiles") result = profile;
    if (path.endsWith("/rpc/catalog")) result = withAbsent;
    if (path.endsWith("/rpc/import_products")) { imported.push(request.postDataJSON()); result = { created: 3, updated: 0 }; }
    if (path.endsWith("/rpc/sync_stock")) { synced.push(request.postDataJSON()); result = { created: 0, updated: 2, stock_updated: 2, unchanged: 0, missing: 0 }; }
    await route.fulfill({ json: result });
  });

  await page.goto("/");
  await page.getByRole("radio", { name: "Farmacia Jauregui" }).click();
  await page.getByLabel("Nombre de usuario").fill("administrador");
  await page.getByLabel("Contraseña").fill("prueba-ficticia");
  await page.getByRole("button", { name: "Ingresar", exact: true }).click();
  await page.getByRole("button", { name: "Inventario", exact: true }).click();
  await page.getByRole("button", { name: "Importar archivo" }).click();
  await page.getByLabel("Archivo de inventario").setInputFiles({ name: "LISTA_PRECIO_20261213_154132.xlsx",
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buffer: await listingXlsx() });
  await expect(page.getByText("4 artículos leídos de LISTA_PRECIO_20261213_154132.xlsx")).toBeVisible();
  await expect(page.getByLabel("Código interno")).toHaveValue("0");
  await expect(page.getByLabel("Código de barras")).toHaveValue("6");
  await expect(page.getByLabel("Precio USD")).toHaveValue("3");
  await page.getByRole("button", { name: "Continuar" }).click();
  await expect(page.getByLabel(/Poner en cero lo que no está en el archivo/)).toBeChecked();
  await expect(page.getByText("1 productos existentes cambiarán su existencia y 1 que no están en el archivo quedarán en cero.")).toBeVisible();
  await expect(page.getByText("Existencia · 3 → 0")).toBeVisible();
  await expect(page.getByText("Código de barras 7100314002110 repetido: el artículo entra sin él.")).toHaveCount(2);
  await page.getByRole("button", { name: "Continuar" }).click();
  await page.getByRole("button", { name: "Confirmar importación" }).click();
  await expect(page.getByText(/3 productos nuevos, 0 actualizados, 2 existencias actualizadas/)).toBeVisible();

  expect(imported[0].rows.map((r) => r.data)).toEqual([
    { code: "200001", name: "ACETAMINOFEN 500 MG X 10", price: "1.00", stock: "12", category: "101" },
    { code: "200002", name: "ACETAMINOFEN 500 MG X 20", price: "2.00", stock: "4", category: "101" },
    { code: "200003", name: "GASA ESTERIL", price: "0.50", stock: "30", barcode: "", category: "300" },
  ]);
  expect(synced[0].rows).toEqual([{ code: "105234", stock: "2" }, { code: "300500", stock: "0" }]);
  expect(errors).toEqual([]);
});
