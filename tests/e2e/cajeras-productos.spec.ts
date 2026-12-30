import { expect, test } from "@playwright/test";

const userId = "4d1f6a2b-8c3e-4f5a-9b6c-7d8e9f0a1b2c";
const issuedAt = new Date().toISOString();
const profile = { id: userId, username: "cajera1", role: "cashier", active: true };
const user = { id: userId, aud: "authenticated", email: "cajera1@accounts.example.com", app_metadata: {}, user_metadata: {} };
const jwt = [Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url"),
  Buffer.from(JSON.stringify({ sub: userId, exp: Math.floor(Date.now() / 1000) + 7200 })).toString("base64url"), "fixture"].join(".");
const catalog = {
  settings: { pharmacy_name: "FarmaWorld San Gerardo C.A.", address: "La Grita, Táchira", phone: "", offline_hours: 24, rate_hours: 24, stale_policy: "confirm", stock_tracking: false, cashier_products: true },
  rate: { id: "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d", ves: 250, cop: 4000, created_at: issuedAt },
  methods: [{ code: "cash", label: "Efectivo" }],
  products: [{ id: "1b2c3d4e-5f6a-4b7c-8d9e-0f1a2b3c4d5e", price_id: "2c3d4e5f-6a7b-4c8d-9e0f-1a2b3c4d5e6f", code: "FW-1", barcode: null,
    name: "Ibuprofeno", price: 3.5, stock: 0, presentation: "Caja", strength: "", active: true, min_stock: 0, updated_at: issuedAt }],
};
const sale = { id: "3d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f6a", occurred_at: issuedAt, cashier_name: "cajera1", customer_id: null, customer_name: null, customer: null,
  total: "7.00", discount: "0", fiscal_status: "pending", reconciliation: false, fiscal_transfers: null,
  sale_items: [{ product_id: catalog.products[0].id, name: "Ibuprofeno", quantity: 2, unit_price: "3.50" }],
  sale_payments: [{ currency: "USD", method: "cash", amount: "7.00", change_amount: "0", usd: "7.00", rate: "1" }] };


for (const enabled of [true, false]) test("cajera " + (enabled ? "con" : "sin") + " permiso para agregar productos", async ({ context, page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const added: unknown[] = [];
  const products = [...catalog.products];
  const current = () => ({ ...catalog, products: [...products], settings: { ...catalog.settings, cashier_products: enabled } });
  await context.route("**/api/login", (route) => route.fulfill({ json: { access_token: jwt, refresh_token: "refresh-fixture" } }));
  await context.route("https://supabase-fixture.example.com/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    let result: unknown = [];
    if (path === "/auth/v1/user") result = { user };
    if (path === "/rest/v1/profiles") result = profile;
    if (path.endsWith("/rpc/catalog")) result = current();
    if (path === "/rest/v1/sales") result = [sale];
    if (path.endsWith("/rpc/add_product")) {
      const args = route.request().postDataJSON(); added.push(args);
      const product = { ...catalog.products[0], id: "6f5e4d3c-2b1a-4098-8765-4321fedcba98", price_id: "7a6b5c4d-3e2f-4a1b-9c8d-7e6f5a4b3c2d", code: "FW-NUEVO",
        name: args.product_name, price: Number(args.sale_price), updated_at: new Date().toISOString() };
      products.push(product);
      result = { id: product.id, code: product.code, name: product.name, price: product.price };
    }
    if (path.endsWith("/rpc/authorize_device")) result = { id: "5e6f7a8b-9c0d-4e1f-8a2b-3c4d5e6f7a8b", shift_required: false, shift_id: null, cashier_id: userId,
      issued_at: new Date().toISOString(), expires_at: new Date(Date.now() + 86400000).toISOString(), rate_hours: 24, stale_policy: "confirm", catalog: current() };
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

  await page.getByRole("button", { name: "Punto de venta", exact: true }).click();
  await page.getByLabel("Buscar medicamentos").fill("Loratadina 10mg");
  await expect(page.getByText("No se encontraron medicamentos.")).toBeVisible();
  const offer = page.getByRole("button", { name: "Agregar «Loratadina 10mg» al inventario" });
  if (!enabled) {
    await expect(offer).toHaveCount(0);
    await page.getByRole("button", { name: "Inventario", exact: true }).click();
    await expect(page.getByRole("button", { name: "Agregar producto" })).toHaveCount(0);
    expect(errors).toEqual([]);
    return;
  }
  await offer.click();
  const form = page.getByRole("region", { name: "Agregar producto" });
  await expect(form.getByLabel("Nombre del producto")).toHaveValue("Loratadina 10mg");
  await form.getByLabel("Precio de venta USD").fill("2,35");
  await form.getByRole("button", { name: "Agregar producto" }).click();
  await expect.poll(() => added).toEqual([{ product_name: "Loratadina 10mg", sale_price: "2.35" }]);
  // Aparece en el catálogo de la caja y se puede vender enseguida.
  const row = page.getByRole("button", { name: /Loratadina 10mg/ }).first();
  await expect(row).toBeVisible();
  await expect(row).toContainText("2,35");
  await row.click();
  await expect(page.locator(".line-total").first()).toContainText("2,35");

  // También desde Inventario.
  await page.getByRole("button", { name: "Inventario", exact: true }).click();
  await page.getByRole("button", { name: "Agregar producto" }).click();
  await expect(page.getByRole("region", { name: "Agregar producto" })).toBeVisible();
  await page.screenshot({ path: "/tmp/claude-0/s/098148195121/scratchpad/agregar-producto.png", fullPage: true });
  expect(errors).toEqual([]);
});
