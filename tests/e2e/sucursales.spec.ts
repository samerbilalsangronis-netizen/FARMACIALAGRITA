import { expect, test, type Request } from "@playwright/test";

const userId = "7a9e5d0c-31b4-4a8f-9d6e-5c2b1a0f9e81";
const rateId = "c3f1a2b4-5d6e-4f70-8a91-b2c3d4e5f607";
const issuedAt = new Date().toISOString();
const profile = { id: userId, username: "cajera1", role: "cashier", active: true };
const user = { id: userId, aud: "authenticated", email: "cajera1@jauregui.accounts.example.com", app_metadata: {}, user_metadata: {} };
const jwt = [Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url"),
  Buffer.from(JSON.stringify({ sub: userId, exp: Math.floor(Date.now() / 1000) + 7200 })).toString("base64url"), "fixture"].join(".");
const product = (id: string, price: string, code: string, name: string, cost: number) =>
  ({ id, price_id: price, code, barcode: null, name, price: cost, stock: 0, presentation: "Caja", strength: "", active: true, min_stock: 0, updated_at: issuedAt });
const catalog = {
  settings: { pharmacy_name: "Farmacia La Grita", address: "La Grita, Táchira", phone: "", offline_hours: 24, rate_hours: 24, stale_policy: "confirm", stock_tracking: true },
  rate: { id: rateId, ves: 250, cop: 4000, created_at: issuedAt },
  methods: [{ code: "cash", label: "Efectivo" }],
  products: [
    product("0b6d2c1e-8f4a-4e3b-9c7d-1a2b3c4d5e6f", "1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f", "LG-1", "Loratadina", 3),
    product("2e3f4a5b-6c7d-4e8f-9a0b-1c2d3e4f5a6b", "3f4a5b6c-7d8e-4f9a-0b1c-2d3e4f5a6b7c", "LG-2", "Omeprazol", 4),
  ],
};

test("La Grita usa su esquema y sus cuentas, y las facturas en espera se retoman y cobran", async ({ context, page }) => {
  const errors: string[] = [];
  const confirmed: { items: { product_id: string; quantity: number }[] }[] = [];
  const logins: unknown[] = [];
  const wrongSchema: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await context.route("**/api/login", async (route) => {
    logins.push(route.request().postDataJSON());
    await route.fulfill({ json: { access_token: jwt, refresh_token: "refresh-fixture" } });
  });
  const schemaOf = (request: Request) => request.headers()["accept-profile"] ?? request.headers()["content-profile"];
  await context.route("https://supabase-fixture.example.com/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path.startsWith("/rest/") && request.method() !== "OPTIONS" && schemaOf(request) !== "lagrita") wrongSchema.push(path);
    let result: unknown = null;
    if (path === "/auth/v1/user") result = { user };
    if (path === "/rest/v1/profiles") result = profile;
    if (path.endsWith("/rpc/catalog")) result = catalog;
    if (path.endsWith("/rpc/authorize_device")) result = {
      id: "5b6c7d8e-9f0a-4b1c-8d2e-3f4a5b6c7d8e", shift_required: true, shift_id: "6c7d8e9f-0a1b-4c2d-9e3f-4a5b6c7d8e9f", cashier_id: userId,
      issued_at: new Date().toISOString(), expires_at: new Date(Date.now() + 86400000).toISOString(), rate_hours: 24, stale_policy: "confirm", catalog,
    };
    if (path === "/rest/v1/customers" || path === "/rest/v1/sales") result = [];
    if (path.endsWith("/rpc/confirm_sale")) {
      const { data } = request.postDataJSON();
      confirmed.push(data);
      result = { id: data.id, reconciliation: false };
    }
    await route.fulfill({ json: result, headers: { "Access-Control-Allow-Origin": "*" } });
  });

  await page.goto("/");
  await expect(page.getByRole("radio", { name: "FarmaWorld" })).toHaveAttribute("aria-checked", "true");
  await page.getByRole("radio", { name: "Farmacia Jauregui" }).click();
  await expect(page.getByRole("img", { name: "Farmacia Jauregui" }).first()).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("data-branch", "lagrita");
  await page.getByLabel("Nombre de usuario").fill("cajera1");
  await page.getByLabel("Contraseña").fill("prueba-ficticia");
  await page.getByRole("button", { name: "Ingresar" }).click();
  await expect(page.getByRole("heading", { name: "Resumen de la farmacia" })).toBeVisible();
  expect(logins).toEqual([{ username: "cajera1", password: "prueba-ficticia", pharmacy: "lagrita" }]);

  await page.getByRole("button", { name: "Abrir punto de venta" }).click();
  await page.getByRole("button", { name: "Preparar este dispositivo", exact: true }).click();
  await page.getByLabel("Clave del dispositivo", { exact: true }).fill("clave local de la grita");
  await page.getByLabel("Confirmar clave").fill("clave local de la grita");
  // Este recorrido cubre el acceso clásico con clave local: no se recuerda el equipo.
  await page.getByLabel(/Recordar este equipo/).uncheck();
  await page.getByRole("button", { name: "Autorizar dispositivo" }).click();
  await expect(page.getByText("Dispositivo preparado", { exact: true })).toBeVisible();

  // Primer cliente: el pago no pasa y la factura queda en espera.
  await page.getByRole("button", { name: "Añadir Loratadina" }).click();
  await page.getByRole("button", { name: "Agregar una unidad de Loratadina" }).click();
  // Sin existencia registrada se vende igual: la importación diaria la corrige.
  await expect(page.getByText("Sin existencia registrada").first()).toBeVisible();
  await expect(page.getByText("Existencia registrada: 0. Se vende igual y se ajusta con la importación diaria.")).toBeVisible();
  await page.getByRole("button", { name: "Pausar factura" }).click();
  const held = page.getByRole("region", { name: "Facturas en espera" });
  await expect(held.getByRole("heading", { name: "Facturas en espera (1)" })).toBeVisible();
  await expect(held).toContainText("1 producto");
  await expect(page.getByText("Agrega un medicamento para empezar.")).toBeVisible();

  // Segundo cliente: se atiende y se cobra mientras la primera espera.
  await page.getByRole("button", { name: "Añadir Omeprazol" }).click();
  await page.getByRole("button", { name: /Usar monto exacto/ }).click();
  await page.getByRole("button", { name: "Confirmar venta" }).click();
  await page.getByRole("button", { name: "Cerrar comprobante" }).click();
  await expect.poll(() => confirmed.length).toBe(1);
  expect(confirmed[0].items).toEqual([{ product_id: catalog.products[1].id, price_id: catalog.products[1].price_id, quantity: 1 }]);

  // La factura en espera sobrevive al cierre de la app (cifrada en el dispositivo).
  await page.close();
  const reopened = await context.newPage();
  reopened.on("pageerror", (error) => errors.push(error.message));
  await reopened.goto("/");
  await expect(reopened.getByRole("radio", { name: "Farmacia Jauregui" })).toHaveAttribute("aria-checked", "true");
  await expect(reopened.locator("html")).toHaveAttribute("data-branch", "lagrita");
  await expect(reopened.getByRole("button", { name: /Entrar como/ })).toHaveCount(0);
  await reopened.getByRole("button", { name: "Acceder sin conexión" }).click();
  await reopened.getByLabel("Nombre de usuario").fill("cajera1");
  await reopened.getByLabel("Clave del dispositivo").fill("clave local de la grita");
  await reopened.getByRole("button", { name: "Desbloquear", exact: true }).click();
  await reopened.getByRole("button", { name: "Punto de venta", exact: true }).click();
  const heldAgain = reopened.getByRole("region", { name: "Facturas en espera" });
  await expect(heldAgain).toContainText("Cliente sin identificar");

  // Una venta en curso pasa a espera al retomar otra.
  await reopened.getByRole("button", { name: "Añadir Omeprazol" }).click();
  await heldAgain.getByRole("button", { name: "Retomar" }).click();
  await expect(reopened.getByRole("heading", { name: "Factura retomada" })).toBeVisible();
  await expect(reopened.locator(".cart-line")).toContainText("Loratadina");
  await expect(reopened.locator(".cart-line")).toContainText("2");
  await expect(heldAgain).toContainText("1 producto");
  await reopened.getByRole("button", { name: /Usar monto exacto/ }).click();
  await reopened.getByRole("button", { name: "Confirmar venta" }).click();
  await reopened.getByRole("button", { name: "Cerrar comprobante" }).click();
  await expect(reopened.getByRole("heading", { name: "Venta actual" })).toBeVisible();

  // La venta pausada al retomar sigue en espera; se descarta sin registrar nada.
  reopened.once("dialog", (dialog) => void dialog.accept());
  await heldAgain.getByRole("button", { name: "Descartar" }).click();
  await expect(heldAgain).toHaveCount(0);
  expect(wrongSchema).toEqual([]);
  expect(errors).toEqual([]);
});
