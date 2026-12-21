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


test("si el servidor deja de reconocer la sesión, pide reconectar en lugar de mostrar permission denied", async ({ context, page }) => {
  let denied = false;
  await context.route("**/api/login", (route) => route.fulfill({ json: { access_token: jwt, refresh_token: "refresh-fixture" } }));
  await context.route("https://supabase-fixture.example.com/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (denied && path.startsWith("/rest/v1/rpc/")) {
      const fn = path.split("/").pop();
      return route.fulfill({ status: 401, json: { code: "42501", details: null, hint: null, message: `permission denied for function ${fn}` } });
    }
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
  await page.getByLabel("Nombre de usuario").fill("cajera1");
  await page.getByLabel("Contraseña").fill("prueba-ficticia");
  await page.getByRole("button", { name: "Ingresar", exact: true }).click();
  await page.getByRole("button", { name: "Preparar dispositivo", exact: true }).click();
  await page.getByLabel("Clave del dispositivo", { exact: true }).fill("000000000000");
  await page.getByLabel("Confirmar clave").fill("000000000000");
  await page.getByRole("button", { name: "Autorizar dispositivo" }).click();
  await expect(page.getByText("Sí, sin claves")).toBeVisible();
  denied = true;
  await page.getByRole("button", { name: "Cierres diarios", exact: true }).click();
  await page.getByRole("button", { name: /Sincronizar|Actualizar/ }).first().click().catch(() => undefined);
  await expect(page.getByRole("button", { name: "Reconectar" })).toBeVisible({ timeout: 15000 });
  await expect(page.getByText(/permission denied/i)).toHaveCount(0);
});
