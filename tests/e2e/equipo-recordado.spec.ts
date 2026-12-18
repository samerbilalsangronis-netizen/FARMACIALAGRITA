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

test("varias cajeras recordadas conservan su sesión; la administración nunca se recuerda y se cierra sola", async ({ context, page }) => {
  const errors: string[] = [];
  const logins: string[] = [];
  const seen: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const people = {
    cajera1: { id: userId, username: "cajera1", role: "cashier" },
    cajera2: { id: "7a8b9c0d-1e2f-4a3b-8c4d-5e6f7a8b9c0d", username: "cajera2", role: "cashier" },
    retenciones: { id: "6f7a8b9c-0d1e-4f2a-8b3c-4d5e6f7a8b9c", username: "retenciones", role: "admin" },
  } as const;
  const tokenFor = (id: string) => [Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url"),
    Buffer.from(JSON.stringify({ sub: id, exp: Math.floor(Date.now() / 1000) + 7200 })).toString("base64url"), "fixture"].join(".");
  const owner = (authorization?: string) => {
    const sub = authorization ? JSON.parse(Buffer.from(authorization.split(".")[1], "base64url").toString()).sub : null;
    return Object.values(people).find((p) => p.id === sub);
  };
  await context.route("**/api/login", async (route) => {
    const { username } = route.request().postDataJSON() as { username: keyof typeof people };
    logins.push(username);
    await route.fulfill({ json: { access_token: tokenFor(people[username].id), refresh_token: "refresh-" + username } });
  });
  await context.route("https://supabase-fixture.example.com/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const who = owner(request.headers()["authorization"]);
    let result: unknown = [];
    if (path.startsWith("/rest/") && who) seen.push(who.username + " " + path);
    if (path === "/auth/v1/user" && who) result = { user: { ...user, id: who.id, email: who.username + "@accounts.example.com" } };
    if (path === "/rest/v1/profiles" && who) result = { ...who, active: true };
    if (path.endsWith("/rpc/catalog")) result = catalog;
    if (path.endsWith("/rpc/authorize_device") && who) result = { id: crypto.randomUUID(), shift_required: false, shift_id: null, cashier_id: who.id,
      issued_at: new Date().toISOString(), expires_at: new Date(Date.now() + 86400000).toISOString(), rate_hours: 24, stale_policy: "confirm", catalog };
    await route.fulfill({ json: result });
  });

  const signIn = async (username: string) => {
    await page.getByLabel("Nombre de usuario").fill(username);
    await page.getByLabel("Contraseña").fill("prueba-ficticia");
    await page.getByRole("button", { name: "Ingresar", exact: true }).click();
    await page.getByRole("button", { name: "Preparar dispositivo", exact: true }).click();
    await page.getByLabel("Clave del dispositivo", { exact: true }).fill("000000000000");
    await page.getByLabel("Confirmar clave").fill("000000000000");
  };
  await page.clock.install();
  await page.goto("/");
  for (const name of ["cajera1", "cajera2"]) {
    await signIn(name);
    await expect(page.getByLabel(/Recordar este equipo/)).toBeChecked();
    await page.getByRole("button", { name: "Autorizar dispositivo" }).click();
    await expect(page.getByText("Sí, sin claves")).toBeVisible();
    await page.getByRole("button", { name: "Cambiar de usuario" }).click();
  }
  expect(logins).toEqual(["cajera1", "cajera2"]);

  // cajera1 entró antes que cajera2: igual conserva su propia sesión y sincroniza con su cuenta.
  for (const [name, again] of [["cajera1", false], ["cajera2", false], ["cajera1", true]] as const) {
    seen.length = 0;
    if (again) await page.reload();
    await page.getByRole("button", { name: new RegExp("Entrar como " + name) }).click();
    await expect(page.getByRole("heading", { name: "Resumen de la farmacia" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Reconectar" })).toHaveCount(0);
    await expect(page.getByText("En línea", { exact: true })).toBeVisible();
    await expect.poll(() => seen.length).toBeGreaterThan(0);
    expect(seen.every((line) => line.startsWith(name + " ")), seen.join(", ")).toBe(true);
    await page.getByRole("button", { name: "Cambiar de usuario" }).click();
  }
  expect(logins).toEqual(["cajera1", "cajera2"]);

  // La administración no ofrece «Recordar este equipo» y no queda en la lista de acceso rápido.
  await signIn("retenciones");
  await expect(page.getByLabel(/Recordar este equipo/)).toHaveCount(0);
  await expect(page.getByText(/la administración no se recuerda en el equipo/)).toBeVisible();
  await page.getByRole("button", { name: "Autorizar dispositivo" }).click();
  await expect(page.getByText("No (administración)")).toBeVisible();
  await expect(page.getByRole("button", { name: "Recordar este equipo" })).toHaveCount(0);

  // Si la deja abierta, a los 10 minutos sin uso se cierra y vuelve a pedir la contraseña.
  await page.clock.fastForward("09:00");
  await expect(page.getByRole("heading", { name: "Resumen de la farmacia" })).toBeVisible();
  await page.clock.fastForward("01:30");
  await expect(page.getByText(/La sesión de administración se cerró tras 10 minutos sin uso/)).toBeVisible();
  await expect(page.getByRole("button", { name: /Entrar como retenciones/ })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Entrar como cajera1/ })).toBeVisible();
  const saved = await page.evaluate(() => Object.keys(localStorage).map((key) => localStorage.getItem(key) ?? ""));
  expect(saved.some((value) => value.includes("retenciones@"))).toBe(false);

  // Equipos donde la versión anterior dejó recordada a la administración: al abrir la app se limpia.
  await page.evaluate(async (adminId) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => { const r = indexedDB.open("FarmaciaLaGrita"); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
    const copy = (store: string, patch: Record<string, unknown>) => new Promise<void>((resolve, reject) => {
      const tx = db.transaction(store, "readwrite"); const os = tx.objectStore(store);
      const get = os.get("cajera1"); get.onsuccess = () => { os.put({ ...get.result, ...patch, id: "retenciones" }); };
      tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error);
    });
    await copy("envelopes", {}); await copy("remembered", { role: "admin" });
    db.close();
    localStorage.setItem("farmacia-sesion:farmaworld:" + adminId, JSON.stringify({ access_token: "x", refresh_token: "y", user: { id: adminId, email: "retenciones@accounts.example.com" } }));
  }, people.retenciones.id);
  await page.reload();
  await expect(page.getByRole("button", { name: /Entrar como cajera1/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /Entrar como retenciones/ })).toHaveCount(0);
  await expect.poll(() => page.evaluate((id) => localStorage.getItem("farmacia-sesion:farmaworld:" + id), people.retenciones.id)).toBeNull();
  expect(errors).toEqual([]);
});
