import { expect, test } from "@playwright/test";

const userId = "8b9c0d1e-2f3a-4b4c-8d5e-6f7a8b9c0d1e";
const jwt = [Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url"),
  Buffer.from(JSON.stringify({ sub: userId, exp: Math.floor(Date.now() / 1000) + 7200 })).toString("base64url"), "fixture"].join(".");
const user = { id: userId, aud: "authenticated", email: "administrador@accounts.example.com", app_metadata: {}, user_metadata: {} };
const now = Date.now();
const day = (back: number) => new Date(now - back * 86_400_000).toLocaleDateString("en-CA", { timeZone: "America/Caracas" });
const at = (back: number, time: string) => day(back) + "T" + time + ":00-04:00";
const catalog = { settings: { pharmacy_name: "FarmaWorld San Gerardo C.A.", address: "La Grita", phone: "", offline_hours: 24, rate_hours: 24, stale_policy: "confirm", stock_tracking: false },
  rate: null, methods: [{ code: "cash", label: "Efectivo" }, { code: "mobile", label: "Pago móvil" }], products: [] };
const summary = (sales: number, usd: number, ves: number, cop: number) => ({ sales, units: sales * 2, usd: usd + ves / 400 + cop / 4000, ves: null, cop: null, without_rate: 0, discounts: 0,
  products: [{ product_id: "p1", name: "Acetaminofén 500 mg", units: sales, subtotal: usd }, { product_id: "p2", name: "Loratadina 10 mg", units: sales, subtotal: 3 }],
  payments: [{ currency: "USD", method: "cash", net: usd }, { currency: "VES", method: "mobile", net: ves }, { currency: "COP", method: "cash", net: cop }] });
const closed = (id: string, register: number, name: string, back: number, from: string, to: string, s: ReturnType<typeof summary>) =>
  ({ id, cashier_id: "c" + register, register_no: register, cashier_name: name, business_day: day(back), started_at: at(back, from), ended_at: at(back, to),
    summary: s, closure: { revision: 1, closed_at: at(back, to), summary: s }, changed: false });
const shifts = [
  closed("ayer-caja1", 1, "caja1", 1, "08:00", "17:30", summary(23, 84.5, 18500, 42000)),
  closed("ayer-caja3", 3, "caja3", 1, "13:00", "21:10", summary(11, 31, 9200, 16000)),
  closed("hoy-caja1-prueba", 1, "caja1", 0, "08:05", "08:20", summary(1, 2, 0, 0)),
  { ...closed("hoy-caja2", 2, "caja2", 0, "08:00", "08:00", summary(6, 22, 4100, 8000)), ended_at: null, closure: null },
];

test("administración ve el turno de ayer de la caja 1 aunque hoy se abrió otro, y filtra por caja", async ({ context, page }, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.setViewportSize({ width: 1440, height: 1000 });
  await context.route("**/api/login", (route) => route.fulfill({ json: { access_token: jwt, refresh_token: "refresh-fixture" } }));
  await context.route("https://supabase-fixture.example.com/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    let result: unknown = [];
    if (path === "/auth/v1/user") result = { user };
    if (path === "/rest/v1/profiles") result = { id: userId, username: "administrador", role: "admin", active: true };
    if (path.endsWith("/rpc/catalog")) result = catalog;
    if (path.endsWith("/rpc/register_shift_day")) {
      const { report_day } = request.postDataJSON();
      result = shifts.filter((s) => s.business_day === report_day || !s.ended_at);
    }
    await route.fulfill({ json: result });
  });
  await page.goto("/");
  await page.getByLabel("Nombre de usuario").fill("administrador");
  await page.getByLabel("Contraseña").fill("prueba-ficticia");
  await page.getByRole("button", { name: "Ingresar", exact: true }).click();
  await page.getByRole("button", { name: "Cierres diarios", exact: true }).click();

  // Por defecto, los últimos 7 días: el turno de ayer de la caja 1 sigue a la vista.
  await expect(page.getByRole("button", { name: "Últimos 7 días" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByText("Turno abierto", { exact: true })).toHaveCount(1);
  await expect(page.getByText("Turno cerrado", { exact: true })).toHaveCount(3);
  const yesterday = page.getByRole("region", { name: "Turnos del " + day(1) });
  await expect(yesterday.getByRole("heading", { name: "Caja 1 · caja1" })).toBeVisible();
  await expect(yesterday.getByRole("heading", { name: "Caja 3 · caja3" })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("cierres-7-dias.png"), fullPage: true });

  // Solo la caja 1: el turno de prueba de hoy y el de ayer.
  await page.getByRole("group", { name: "Caja" }).getByRole("button", { name: "Caja 1" }).click();
  await expect(page.getByRole("heading", { name: "Caja 1 · caja1" })).toHaveCount(2);
  await expect(page.getByRole("heading", { name: "Caja 3 · caja3" })).toHaveCount(0);
  await yesterday.getByRole("button", { name: "Ver detalle" }).click();
  await expect(yesterday.getByText("Acetaminofén 500 mg")).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("cierres-caja-1.png"), fullPage: true });
  const downloading = page.waitForEvent("download");
  await yesterday.getByRole("button", { name: "PDF del turno" }).click();
  expect((await downloading).suggestedFilename()).toBe("cierre-turnos-" + day(1) + "-caja-1-ayer-caj.pdf");

  // «Ayer» muestra solo ese día; el turno abierto de hoy sigue arriba.
  await page.getByRole("group", { name: "Caja" }).getByRole("button", { name: "Todas las cajas" }).click();
  await page.getByRole("button", { name: "Ayer", exact: true }).click();
  await expect(page.getByText("Turno cerrado", { exact: true })).toHaveCount(2);
  const consolidated = page.waitForEvent("download");
  await page.getByRole("button", { name: "PDF consolidado de turnos" }).click();
  expect((await consolidated).suggestedFilename()).toBe("cierre-turnos-" + day(1) + "-consolidado.pdf");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "Últimos 7 días" }).click();
  await page.screenshot({ path: testInfo.outputPath("cierres-telefono.png"), fullPage: true });
  expect(errors).toEqual([]);
});

test("la cajera abre Cierres con turnos cerrados sin recibir montos y la pantalla no se cae", async ({ context, page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  // Igual que private.cashier_summary: solo ventas, unidades y productos sin subtotal.
  const cashierSummary = (s: ReturnType<typeof summary>) => ({ sales: s.sales, units: s.units, products: s.products.map(({ subtotal: _, ...p }) => p) });
  const cashierShifts = shifts.map((s) => ({ ...s, cashier_id: undefined, summary: cashierSummary(s.summary),
    closure: s.closure && { ...s.closure, summary: cashierSummary(s.closure.summary) }, changed: s.id === "ayer-caja1" }));
  await context.route("**/api/login", (route) => route.fulfill({ json: { access_token: jwt, refresh_token: "refresh-fixture" } }));
  await context.route("https://supabase-fixture.example.com/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    let result: unknown = [];
    if (path === "/auth/v1/user") result = { user };
    if (path === "/rest/v1/profiles") result = { id: userId, username: "caja1", role: "cashier", active: true, register_no: 1 };
    if (path.endsWith("/rpc/catalog")) result = catalog;
    if (path.endsWith("/rpc/register_shift_day")) {
      const { report_day } = request.postDataJSON();
      result = cashierShifts.filter((s) => s.business_day === report_day || !s.ended_at);
    }
    await route.fulfill({ json: result });
  });
  await page.goto("/");
  await page.getByLabel("Nombre de usuario").fill("caja1");
  await page.getByLabel("Contraseña").fill("prueba-ficticia");
  await page.getByRole("button", { name: "Ingresar", exact: true }).click();
  await page.getByRole("button", { name: "Cierres diarios", exact: true }).click();
  await page.getByRole("button", { name: "Últimos 7 días" }).click();
  await expect(page.getByRole("heading", { name: "Caja 1 · caja1" }).first()).toBeVisible();
  await expect(page.getByText("Acetaminofén 500 mg").first()).toBeVisible();
  await expect(page.getByText(/USD|VES|COP/)).toHaveCount(0);
  expect(errors).toEqual([]);
});
