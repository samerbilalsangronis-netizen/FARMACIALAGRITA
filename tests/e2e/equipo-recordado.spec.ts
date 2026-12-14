import { expect, test } from "@playwright/test";

const userId = "4d1f6a2b-8c3e-4f5a-9b6c-7d8e9f0a1b2c";
const issuedAt = new Date().toISOString();
const profile = { id: userId, username: "cajera1", role: "cashier", active: true };
const user = { id: userId, aud: "authenticated", email: "cajera1@accounts.example.com", app_metadata: {}, user_metadata: {} };
const jwt = [Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url"),
  Buffer.from(JSON.stringify({ sub: userId, exp: Math.floor(Date.now() / 1000) + 7200 })).toString("base64url"), "fixture"].join(".");
const catalog = {
  settings: { pharmacy_name: "FarmaWorld San Gerardo C.A.", address: "La Grita, Táchira", phone: "", offline_hours: 24, rate_hours: 24, stale_policy: "confirm", stock_tracking: false },
  rate: { id: "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d", ves: 250, cop: 4000, created_at: issuedAt },
  methods: [{ code: "cash", label: "Efectivo" }],
  products: [{ id: "1b2c3d4e-5f6a-4b7c-8d9e-0f1a2b3c4d5e", price_id: "2c3d4e5f-6a7b-4c8d-9e0f-1a2b3c4d5e6f", code: "FW-1", barcode: null,
    name: "Ibuprofeno", price: 3.5, stock: 0, presentation: "Caja", strength: "", active: true, min_stock: 0, updated_at: issuedAt }],
};
const sale = { id: "3d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f6a", occurred_at: issuedAt, cashier_name: "cajera1", customer_id: null, customer_name: null, customer: null,
  total: "7.00", discount: "0", fiscal_status: "pending", reconciliation: false, fiscal_transfers: null,
  sale_items: [{ product_id: catalog.products[0].id, name: "Ibuprofeno", quantity: 2, unit_price: "3.50" }],
  sale_payments: [{ currency: "USD", method: "cash", amount: "7.00", change_amount: "0", usd: "7.00", rate: "1" }] };

test("equipo recordado: entra sin claves, cambia de usuario, se olvida; la cajera ve productos sin montos", async ({ context, page }, testInfo) => {
  const errors: string[] = [];
  let logins = 0;
  page.on("pageerror", (error) => errors.push(error.message));
  await context.route("**/api/login", async (route) => { logins++; await route.fulfill({ json: { access_token: jwt, refresh_token: "refresh-fixture" } }); });
  await context.route("https://supabase-fixture.example.com/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    let result: unknown = [];
    if (path === "/auth/v1/user") result = { user };
    if (path === "/rest/v1/profiles") result = profile;
    if (path.endsWith("/rpc/catalog")) result = catalog;
    if (path === "/rest/v1/sales") result = [sale];
    if (path.endsWith("/rpc/authorize_device")) result = { id: "5e6f7a8b-9c0d-4e1f-8a2b-3c4d5e6f7a8b", shift_required: false, shift_id: null, cashier_id: userId,
      issued_at: new Date().toISOString(), expires_at: new Date(Date.now() + 86400000).toISOString(), rate_hours: 24, stale_policy: "confirm", catalog };
    await route.fulfill({ json: result });
  });

  await page.goto("/");
  await expect(page.getByRole("button", { name: /Entrar como/ })).toHaveCount(0);
  await page.getByLabel("Nombre de usuario").fill("cajera1");
  await page.getByLabel("Contraseña").fill("prueba-ficticia");
  await page.getByRole("button", { name: "Ingresar", exact: true }).click();
  await page.getByRole("button", { name: "Preparar dispositivo", exact: true }).click();
  await expect(page.getByLabel(/Recordar este equipo/)).toBeChecked();
  await page.getByLabel("Clave del dispositivo", { exact: true }).fill("000000000000");
  await page.getByLabel("Confirmar clave").fill("000000000000");
  await page.getByRole("button", { name: "Autorizar dispositivo" }).click();
  await expect(page.getByText("Sí, sin claves")).toBeVisible();

  // Historial de la cajera: productos y cantidades, sin total ni cobros.
  await page.getByRole("button", { name: "Historial de ventas", exact: true }).click();
  const table = page.getByRole("table");
  await expect(table.getByRole("columnheader", { name: "Productos" })).toBeVisible();
  await expect(table).toContainText("2 × Ibuprofeno");
  await expect(table).not.toContainText("7,00");
  await expect(page.getByLabel("Moneda")).toHaveCount(0);

  // Cambiar de usuario no olvida el equipo: vuelve a entrar con un toque.
  await page.getByRole("button", { name: "Cambiar de usuario" }).click();
  await page.screenshot({ path: testInfo.outputPath("acceso-recordado.png") });
  await page.getByRole("button", { name: /Entrar como cajera1/ }).click();
  await expect(page.getByRole("heading", { name: "Resumen de la farmacia" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Reconectar" })).toHaveCount(0);
  expect(logins).toBe(1);

  // Al recargar la página (o volver la luz) tampoco pide claves.
  await page.reload();
  await page.getByRole("button", { name: /Entrar como cajera1/ }).click();
  await expect(page.getByText("Sí, sin claves")).toBeVisible();

  // Olvidar el equipo: la próxima vez se piden contraseña y clave.
  await page.getByRole("button", { name: "Olvidar este equipo" }).click();
  await expect(page.getByText("Equipo recordado").locator("..")).toContainText("No");
  await page.getByRole("button", { name: "Cambiar de usuario" }).click();
  await expect(page.getByLabel("Nombre de usuario")).toBeVisible();
  await expect(page.getByRole("button", { name: /Entrar como/ })).toHaveCount(0);
  expect(await page.evaluate(() => Object.keys(localStorage).filter((k) => k.includes("-auth-token")))).toEqual([]);
  expect(errors).toEqual([]);
});
