import { expect, test } from "@playwright/test";

const userId = "2dd1b4b8-35be-4f56-8278-599300013b31";
const productId = "4094fc72-6ec9-4ea3-9ac4-083fb4a6c6bd";
const priceId = "a9ca8311-a502-4bdf-8761-e97373a11c57";
const rateId = "450472d9-b6b8-4237-b85e-3c2f6691f15f";
const issuedAt = new Date().toISOString();
const profile = { id: userId, username: "cajero01", role: "cashier", active: true };
const user = { id: userId, aud: "authenticated", email: "cajero01@accounts.example.com", app_metadata: {}, user_metadata: {} };
const jwt = [Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url"),
  Buffer.from(JSON.stringify({ sub: userId, exp: Math.floor(Date.now() / 1000) + 7200 })).toString("base64url"), "fixture"].join(".");
const catalog = {
  settings: { pharmacy_name: "Farmacia La Grita", address: "La Grita, Táchira", phone: "", offline_hours: 24, rate_hours: 24, stale_policy: "confirm" },
  rate: { id: rateId, ves: 250, cop: 4000, created_at: issuedAt },
  methods: [{ code: "cash", label: "Efectivo" }, { code: "mobile", label: "Pago móvil" }],
  products: [{ id: productId, price_id: priceId, code: "ACET", barcode: "101", name: "Acetaminofén", price: 5, stock: 3,
    presentation: "Caja", strength: "500 mg", active: true, min_stock: 1, updated_at: issuedAt }],
};

test("registra cliente y venta offline, reabre la PWA y sincroniza una sola vez", async ({ context, page }, testInfo) => {
  const noStockCatalog = { ...catalog, settings: { ...catalog.settings, stock_tracking: false }, products: catalog.products.map(p => ({ ...p, stock: 0 })) };
  const accepted = new Map<string, Record<string, unknown>>();
  const registeredCustomer = { id: "66188d88-40db-4a94-8d5c-4066a55a48b1", name: "Cliente de prueba", document: "V-12345678", phone: "" };
  const cachedCustomer = { id: "42abbec2-8ffc-4ae8-b128-4edb8d0a24ea", name: "Cliente existente", document: "V-87654321", phone: "" };
  let customerSaves = 0;
  let sendCount = 0;
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await context.route("**/api/login", async (route) => {
    await route.fulfill({ json: { access_token: jwt, refresh_token: "refresh-fixture" } });
  });
  await context.route("https://supabase-fixture.example.com/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    let result: unknown = null;
    if (path === "/auth/v1/user") result = { user };
    if (path === "/rest/v1/profiles") result = profile;
    if (path.endsWith("/rpc/catalog")) result = noStockCatalog;
    if (path.endsWith("/rpc/authorize_device")) result = {
      id: crypto.randomUUID(), shift_required: true, shift_id: "44444444-4444-4444-8444-444444444444", cashier_id: userId, issued_at: new Date().toISOString(),
      expires_at: new Date(Date.now() + 86400000).toISOString(), rate_hours: 24, stale_policy: "confirm", catalog: noStockCatalog,
    };
    if (path === "/rest/v1/customers") {
      const requestedDocument = new URL(request.url()).searchParams.get("document");
      result = requestedDocument ? [] : [cachedCustomer, ...(customerSaves ? [registeredCustomer] : [])];
    }
    if (path.endsWith("/rpc/save_customer")) {
      const { data } = request.postDataJSON();
      expect(data).toMatchObject({ name: registeredCustomer.name, document: registeredCustomer.document });
      customerSaves++;
      result = registeredCustomer.id;
    }
    if (path.endsWith("/rpc/confirm_sale")) {
      expect(customerSaves).toBe(1);
      sendCount++;
      const { data } = request.postDataJSON();
      expect(data.customer_id).toBe(registeredCustomer.id);
      const old = accepted.get(data.id);
      expect(!old || JSON.stringify(old) === JSON.stringify(data)).toBe(true);
      accepted.set(data.id, data);
      result = { id: data.id, reconciliation: false };
    }
    if (path === "/rest/v1/sales") result = [];
    await route.fulfill({ json: result, headers: { "Access-Control-Allow-Origin": "*" } });
  });
  await page.goto("/");
  await page.getByLabel("Nombre de usuario").fill("cajero01");
  await page.getByLabel("Contraseña").fill("prueba-ficticia");
  await page.getByRole("button", { name: "Ingresar" }).click();
  await expect(page.getByRole("heading", { name: "Resumen de la farmacia" })).toBeVisible();
  await page.getByRole("button", { name: "Abrir punto de venta" }).click();
  await page.getByRole("button", { name: "Añadir Acetaminofén" }).click();
  await page.getByLabel("Moneda", { exact: true }).selectOption("VES");
  await page.getByLabel("Método", { exact: true }).selectOption("mobile");
  await expect(page.getByText("Total a cobrar", { exact: true }).locator("..")).toContainText("Bs. 1.250,00");
  await expect(page.getByText("Pendiente por cobrar", { exact: true }).locator("..")).toContainText("Bs. 1.250,00");
  await page.getByRole("button", { name: "Usar monto exacto · Bs. 1.250,00" }).click();
  await expect(page.getByLabel("Recibido")).toHaveValue("1250.00");
  await page.getByLabel("Moneda", { exact: true }).selectOption("COP");
  await expect(page.getByLabel("Recibido")).toHaveValue("");
  await expect(page.getByText("Total a cobrar", { exact: true }).locator("..")).toContainText("20.000");
  await page.getByLabel("Moneda", { exact: true }).selectOption("VES");
  await page.getByLabel("Recibido").fill("750");
  await page.getByRole("button", { name: "Añadir pago" }).click();
  await page.getByRole("button", { name: /Usar monto exacto.*USD.*2,00/ }).click();
  await expect(page.getByLabel("Recibido").nth(1)).toHaveValue("2.00");
  const confirmSale = page.getByRole("button", { name: "Confirmar venta" });
  await expect(confirmSale).toBeDisabled();
  await expect(page.getByText("Prepara este dispositivo con internet para confirmar la venta.")).toBeVisible();
  await page.getByRole("button", { name: "Preparar este dispositivo", exact: true }).click();
  await expect(page.getByLabel("Clave del dispositivo", { exact: true })).toBeFocused();
  await page.getByLabel("Clave del dispositivo", { exact: true }).fill("mi clave local de prueba");
  await page.getByLabel("Confirmar clave").fill("mi clave local de prueba");
  await page.getByRole("button", { name: "Autorizar dispositivo" }).click();
  await expect(page.getByText("Dispositivo preparado", { exact: true })).toBeVisible();
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
  await expect(page.getByRole("status").filter({ hasText: "En línea" })).toBeVisible();

  await context.setOffline(true);
  await expect(confirmSale).toBeEnabled();
  await page.getByRole("button", { name: "Seleccionar", exact: true }).click();
  await page.getByLabel("Buscar cliente por nombre o documento").fill(cachedCustomer.document);
  await expect(page.getByRole("button", { name: /Cliente existente/ })).toBeVisible();
  await page.getByRole("button", { name: "Registrar cliente", exact: true }).click();
  await page.getByLabel("Nombre completo").fill(registeredCustomer.name);
  await page.getByLabel("Cédula o documento").fill(registeredCustomer.document.toLowerCase());
  await page.getByRole("button", { name: "Guardar y asignar cliente" }).click();
  await expect(page.getByText(registeredCustomer.name + " · " + registeredCustomer.document)).toBeVisible();
  await confirmSale.click();
  await expect(page.getByText("COMPROBANTE INTERNO DE CONTROL — NO ES FACTURA FISCAL")).toBeVisible();
  await expect(page.getByText("1 venta pendiente de sincronizar", { exact: false })).toBeVisible();
  const receipt = page.getByRole("dialog", { name: "Comprobante de venta" });
  await expect(receipt.getByText("Documento " + registeredCustomer.document)).toBeVisible();
  await expect(receipt.getByRole("img", { name: "Logo de FarmaWorld" })).toBeVisible();
  await receipt.screenshot({ path: testInfo.outputPath("comprobante.png") });
  const downloading = page.waitForEvent("download");
  await receipt.getByRole("button", { name: "PDF", exact: true }).click();
  const download = await downloading;
  expect(download.suggestedFilename()).toMatch(/^comprobante-.*\.pdf$/);
  await download.saveAs(testInfo.outputPath("comprobante.pdf"));
  expect(accepted.size).toBe(0);
  expect(customerSaves).toBe(0);

  await page.close();
  const reopened = await context.newPage();
  reopened.on("pageerror", (error) => errors.push(error.message));
  await reopened.goto("/");
  // Equipo recordado: se entra con un toque, sin contraseña ni clave local, aun sin internet.
  await reopened.getByRole("button", { name: /Entrar como cajero01/ }).click();
  await expect(reopened.getByLabel("Clave del dispositivo")).toHaveCount(0);
  await expect(reopened.getByText("1 venta pendiente de sincronizar", { exact: false })).toBeVisible();
  await reopened.getByRole("button", { name: "Historial de ventas" }).click();
  await expect(reopened.getByText("Guardada en el dispositivo", { exact: true })).toBeVisible();
  await reopened.getByRole("button", { name: "Clientes", exact: true }).click();
  await expect(reopened.getByRole("cell", { name: registeredCustomer.document })).toBeVisible();
  await reopened.getByRole("button", { name: "Historial de ventas", exact: true }).click();

  await context.setOffline(false);
  // La sesión quedó guardada en el equipo: sincroniza sola al volver la conexión, sin "Reconectar".
  await expect(reopened.getByRole("table").getByText("Sincronizada", { exact: true })).toBeVisible();
  await expect(reopened.getByRole("button", { name: "Reconectar", exact: true })).toHaveCount(0);
  await reopened.getByRole("button", { name: "Actualizar y sincronizar" }).click();
  await expect(reopened.getByRole("status").filter({ hasText: "En línea" })).toBeVisible();
  expect(customerSaves).toBe(1);
  expect(sendCount).toBe(1);
  expect(accepted.size).toBe(1);
  expect([...accepted.values()][0].payments).toEqual([
    { currency: "VES", method: "mobile", amount: "750", change_amount: "0.00" },
    { currency: "USD", method: "cash", amount: "2.00", change_amount: "0.00" },
  ]);
  expect(errors).toEqual([]);
});

test("conserva el formulario de un producto nuevo mientras se sincroniza el inventario", async ({ context, page }) => {
  const currentCatalog = { ...catalog, simple_pricing_enabled: true, settings: {...catalog.settings, markup_percent:25}, products: catalog.products.map(p=>({...p,net_cost:null as number|null,markup_percent:null as number|null})) };
  let holdSync: Promise<void> | undefined;
  let saveCount = 0;
  let adjustmentCount = 0;
  await context.route("**/api/login", (route) =>
    route.fulfill({ json: { access_token: jwt, refresh_token: "refresh-fixture" } }));
  await context.route("https://supabase-fixture.example.com/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    let result: unknown = [];
    if (path === "/auth/v1/user") result = { user };
    if (path === "/rest/v1/profiles") result = { ...profile, role: "admin" };
    if (path.endsWith("/rpc/catalog")) result = currentCatalog;
    if (path.endsWith("/rpc/authorize_device")) {
      await holdSync;
      result = {
        id: crypto.randomUUID(), cashier_id: userId, issued_at: new Date().toISOString(),
        expires_at: new Date(Date.now() + 86400000).toISOString(), rate_hours: 24, stale_policy: "confirm", catalog: currentCatalog,
      };
    }
    if (path.endsWith("/rpc/adjust_inventory")) {
      const { product, delta, reason } = request.postDataJSON();
      expect(reason).toBe("Conteo físico de prueba"); expect(delta).toBe(2); adjustmentCount++;
      currentCatalog.products.find((p) => p.id === product)!.stock += delta;
    }
    if (path.endsWith("/rpc/save_simple_product")) {
      const { data, expected } = request.postDataJSON(); saveCount++;
      expect(data).not.toHaveProperty("stock"); expect(data.expected_markup).toBe(25);
      const existing = currentCatalog.products.find((product) => product.id === data.id);
      if (existing) {
        expect(expected).toBe(issuedAt);expect(data.net_cost).toBe("4.25");
        existing.price=5.31;existing.net_cost=4.25;result=existing.id;
      } else {
        expect(expected).toBeNull();expect(data.net_cost).toBe("3.50");
        const id=crypto.randomUUID(); currentCatalog.products.push({...catalog.products[0],id,price_id:crypto.randomUUID(),code:"PRUEBA-001",name:data.name,price:4.38,net_cost:3.5,markup_percent:25,stock:0,updated_at:issuedAt});result=id;
      }
    }
    await route.fulfill({ json: result, headers: { "Access-Control-Allow-Origin": "*" } });
  });
  await page.goto("/");
  await page.getByLabel("Nombre de usuario").fill("cajero01");
  await page.getByLabel("Contraseña").fill("prueba-ficticia");
  await page.getByRole("button", { name: "Ingresar" }).click();
  await expect(page.getByRole("heading", { name: "Resumen de la farmacia" })).toBeVisible();
  await page.getByRole("button", { name: "Preparar dispositivo", exact: true }).click();
  await page.getByLabel("Clave del dispositivo", { exact: true }).fill("mi clave local de prueba");
  await page.getByLabel("Confirmar clave").fill("mi clave local de prueba");
  await page.getByRole("button", { name: "Autorizar dispositivo" }).click();
  await expect(page.getByText("Dispositivo preparado", { exact: true })).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: "En línea" })).toBeVisible();
  await page.getByRole("button", { name: "Inventario", exact: true }).click();
  await page.getByRole("button", { name: "Nuevo producto" }).click();
  await expect(page.getByLabel("Código interno", { exact: true })).toHaveCount(0);
  await page.getByLabel("Nombre", { exact: true }).fill("Producto nuevo");

  let releaseSync!: () => void;
  holdSync = new Promise<void>((resolve) => { releaseSync = resolve; });
  try {
    await page.getByRole("button", { name: "Actualizar y sincronizar" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Sincronizando" })).toBeVisible();
    await expect(page.getByLabel("Nombre", { exact: true })).toHaveValue("Producto nuevo", { timeout: 2500 });
  } finally {
    releaseSync();
  }

  await expect(page.getByRole("status").filter({ hasText: "En línea" })).toBeVisible();
  await context.setOffline(true);
  await expect(page.getByRole("button", { name: "Guardar producto" })).toBeDisabled();
  await expect(page.getByLabel("Nombre", { exact: true })).toHaveValue("Producto nuevo");
  await context.setOffline(false);
  await expect(page.getByRole("button", { name: "Guardar producto" })).toBeEnabled();
  await page.getByLabel("Precio de costo USD", { exact: true }).fill("3,50");
  await expect(page.getByLabel("Precio de venta USD", { exact: true })).toHaveValue("4.38");
  await page.getByRole("button", { name: "Guardar producto" }).click();
  await expect(page.getByText("Producto registrado.", { exact: true })).toBeVisible();
  const row = page.getByRole("row").filter({ has: page.getByText("Producto nuevo", { exact: true }) });
  await expect(row).toBeVisible();
  expect(saveCount).toBe(1);
  await row.getByRole("button", { name: "Editar" }).click();
  const editor = row.locator("xpath=following-sibling::tr[1]");
  await expect(editor.getByRole("heading", { name: "Editar Producto nuevo" })).toBeFocused();
  await editor.getByLabel("Precio de costo USD", { exact: true }).fill("4,25");
  await editor.getByRole("button", { name: "Guardar producto" }).click();
  await expect(row).toContainText("5,31");
  expect(saveCount).toBe(2);
  const totalUnits = page.getByText("Unidades en existencia", {exact:true}).locator("..");
  const valuation = page.getByText("Valor del inventario en USD", {exact:true}).locator("..");
  await expect(totalUnits).toContainText("3"); await expect(valuation).toContainText("15,00");
  await page.getByLabel("Filtrar inventario").fill("PRUEBA-001");
  await expect(totalUnits).toContainText("3"); await expect(valuation).toContainText("15,00");
  await row.getByRole("button", {name:"Ajustar",exact:true}).click();
  const adjustment = row.locator("xpath=following-sibling::tr[1]");
  await expect(adjustment.getByRole("heading",{name:"Ajustar existencias de Producto nuevo"})).toBeFocused();
  await adjustment.getByLabel("Cantidad de ajuste").fill("2");
  await adjustment.getByLabel("Motivo",{exact:true}).fill("Conteo físico de prueba");
  await adjustment.getByRole("button",{name:"Registrar ajuste"}).click();
  await expect(page.getByText("Movimiento guardado en el inventario.",{exact:true})).toBeVisible();
  expect(adjustmentCount).toBe(1);
  await expect(totalUnits).toContainText("5"); await expect(valuation).toContainText("25,62");
});

test("cada cajera cierra su caja y la administración descarga los tres cierres", async ({ browser }, testInfo) => {
  const summary = {
    sales: 1, units: 2, usd: 5, ves: 1250, cop: 20000, without_rate: 0, discounts: 0,
    products: [{ product_id: productId, name: "Acetaminofén", units: 2, subtotal: 5 }],
    payments: [{ currency: "USD", method: "cash", net: 5 }],
  };
  const closed = { revision: 1, closed_at: issuedAt, cashier_name: "cajera1", summary };
  let closeCount = 0;
  for (const role of ["cashier", "admin"] as const) {
    const context = await browser.newContext();
    try {
      await context.route("**/api/login", (route) => route.fulfill({ json: { access_token: jwt, refresh_token: "refresh-fixture" } }));
      await context.route("https://supabase-fixture.example.com/**", async (route) => {
        const path = new URL(route.request().url()).pathname;
        if (path.endsWith("/rpc/register_shift_day")) {
          await route.fulfill({status:404,json:{message:"Could not find the function public.register_shift_day in the schema cache"}}); return;
        }
        let result: unknown = [];
        if (path === "/auth/v1/user") result = { user };
        if (path === "/rest/v1/profiles") result = { ...profile, role };
        if (path.endsWith("/rpc/catalog")) result = catalog;
        if (path.endsWith("/rpc/close_register")) {
          expect(role).toBe("cashier");
          closeCount++;
          result = 1;
        }
        if (path.endsWith("/rpc/register_day") || path.endsWith("/rpc/register_overview")) {
          const box = { register_no: 1, username: "cajera1", summary, closure: closeCount ? closed : null, changed: false };
          result = role === "cashier" ? [box] : [box, ...[2, 3].map((n) => ({
            ...box, register_no: n, username: "cajera" + n, closure: { ...closed, cashier_name: "cajera" + n },
          }))];
        }
        await route.fulfill({ json: result, headers: { "Access-Control-Allow-Origin": "*" } });
      });
      const page = await context.newPage();
      await page.goto("http://127.0.0.1:3417/");
      await page.getByLabel("Nombre de usuario").fill("cajero01");
      await page.getByLabel("Contraseña").fill("prueba-ficticia");
      await page.getByRole("button", { name: "Ingresar" }).click();
      if (role === "admin") {
        await expect(page.getByRole("heading", { name: "Ventas por turno de caja" })).toBeVisible();
        await expect(page.getByRole("heading", { name: "Caja 3", exact: true })).toBeVisible();
      } else {
        await expect(page.getByRole("heading", { name: "Resumen de la farmacia" })).toBeVisible();
        await expect(page.getByRole("heading", { name: "Ventas por turno de caja" })).toHaveCount(0);
      }
      await page.getByRole("button", { name: "Cierres diarios", exact: true }).click();
      await expect(page.getByRole("heading", { name: "Caja 1", exact: true })).toBeVisible();
      if (role === "cashier") {
        await expect(page.getByRole("heading", { name: "Caja 2", exact: true })).toHaveCount(0);
        await expect(page.getByRole("button", { name: "PDF consolidado" })).toHaveCount(0);
        await page.getByRole("button", { name: "Cerrar caja", exact: true }).click();
        await page.getByRole("button", { name: "Confirmar cierre" }).click();
        await expect(page.getByText("Cierre registrado · Versión 1")).toBeVisible();
        // Las cajeras ya no reciben el reporte: ni PDF ni importes, solo productos y unidades.
        await expect(page.getByRole("button", { name: "PDF de la caja" })).toHaveCount(0);
        await expect(page.getByText(/Total de referencia/)).toHaveCount(0);
      } else {
        await expect(page.getByRole("heading", { name: "Caja 3", exact: true })).toBeVisible();
        const downloading = page.waitForEvent("download");
        await page.getByRole("button", { name: "PDF consolidado" }).click();
        const download = await downloading;
        expect(download.suggestedFilename()).toMatch(/consolidado\.pdf$/);
        await download.saveAs(testInfo.outputPath("cierre-consolidado.pdf"));
      }
    } finally {
      await context.close();
    }
  }
  expect(closeCount).toBe(1);
});

test("abre dos turnos, bloquea ventas sin turno y descarga cierres con horario completo", async ({ context, page }, testInfo) => {
  const shifts: { id: string; register_no: number; cashier_name: string; business_day: string; started_at: string; ended_at: string | null; summary: object; closure: object | null; changed: boolean }[] = [];
  const summary = {sales:1,units:2,usd:5,ves:1250,cop:20000,without_rate:0,discounts:0,products:[{product_id:productId,name:"Acetaminofén",units:2,subtotal:5}],payments:[{currency:"USD",method:"cash",net:5}]};
  const day = new Date().toLocaleDateString("en-CA",{timeZone:"America/Caracas"});
  let grantNumber = 0;
  await context.route("**/api/login",(r)=>r.fulfill({json:{access_token:jwt,refresh_token:"refresh-fixture"}}));
  await context.route("https://supabase-fixture.example.com/**",async(route)=>{
    const request=route.request(); const path=new URL(request.url()).pathname; let result:unknown=[];
    if(path==="/auth/v1/user") result={user};
    if(path==="/rest/v1/profiles") result=profile;
    if(path.endsWith("/rpc/catalog")) result=catalog;
    if(path.endsWith("/rpc/register_shift_day")) result=shifts;
    if(path.endsWith("/rpc/authorize_device")) result={id:"grant-"+(++grantNumber),cashier_id:userId,issued_at:new Date().toISOString(),expires_at:new Date(Date.now()+86400000).toISOString(),rate_hours:24,stale_policy:"confirm",catalog,shift_required:true,shift_id:shifts.find(s=>!s.ended_at)?.id??null};
    if(path.endsWith("/rpc/open_register_shift")) {
      const {request_id}=request.postDataJSON();
      shifts.push({id:request_id,register_no:3,cashier_name:"caja3",business_day:day,started_at:new Date().toISOString(),ended_at:null,summary,closure:null,changed:false}); result=request_id;
    }
    if(path.endsWith("/rpc/close_register_shift")) {
      const {shift}=request.postDataJSON(); const row=shifts.find(s=>s.id===shift)!;
      row.ended_at=new Date().toISOString(); row.closure={revision:1,closed_at:row.ended_at,summary}; result=1;
    }
    await route.fulfill({json:result});
  });
  await page.goto("/"); await page.getByLabel("Nombre de usuario").fill("caja3"); await page.getByLabel("Contraseña").fill("fixture"); await page.getByRole("button",{name:"Ingresar",exact:true}).click();
  await page.getByRole("button",{name:"Preparar dispositivo",exact:true}).click();
  await page.getByLabel("Clave del dispositivo",{exact:true}).fill("clave de dispositivo prueba"); await page.getByLabel("Confirmar clave").fill("clave de dispositivo prueba"); await page.getByRole("button",{name:"Autorizar dispositivo"}).click();
  await expect(page.getByText("Dispositivo preparado",{exact:true})).toBeVisible();
  await page.getByRole("button",{name:"Punto de venta",exact:true}).click();
  await expect(page.getByRole("button",{name:"Ir a Cierres diarios"})).toBeVisible();
  await expect(page.getByRole("button",{name:"Confirmar venta",exact:true})).toBeDisabled();
  await page.getByRole("button",{name:"Ir a Cierres diarios"}).click();
  await page.getByRole("button",{name:"Iniciar turno",exact:true}).click();
  await expect(page.getByText("Turno abierto",{exact:true})).toBeVisible();
  await page.getByRole("button",{name:"Cerrar turno",exact:true}).click(); await page.getByRole("button",{name:"Confirmar cierre",exact:true}).click();
  await expect(page.getByText("Turno cerrado",{exact:true})).toHaveCount(1);
  await page.getByRole("button",{name:"Punto de venta",exact:true}).click(); await expect(page.getByRole("button",{name:"Ir a Cierres diarios"})).toBeVisible();
  await page.getByRole("button",{name:"Ir a Cierres diarios"}).click(); await page.getByRole("button",{name:"Iniciar turno",exact:true}).click();
  await page.getByRole("button",{name:"Cerrar turno",exact:true}).click(); await page.getByRole("button",{name:"Confirmar cierre",exact:true}).click();
  await expect(page.getByText("Turno cerrado",{exact:true})).toHaveCount(2);
  // Aunque el servidor aún envíe importes (migración 015 sin aplicar), la cajera solo ve productos y unidades.
  await expect(page.getByRole("button",{name:"PDF del turno",exact:true})).toHaveCount(0);
  await expect(page.getByText(/Cobros reales|Total de referencia/)).toHaveCount(0);
  await expect(page.getByText("Acetaminofén").first()).toBeVisible();
  await page.screenshot({path:testInfo.outputPath("turnos.png"),fullPage:true});
  expect(shifts).toHaveLength(2); expect(shifts.every(s=>s.closure)).toBe(true);
});

test("administración descarga un consolidado de seis turnos de tres cajas",async({context,page},testInfo)=>{
  const day=new Date().toLocaleDateString("en-CA",{timeZone:"America/Caracas"});
  const summary={sales:1,units:2,usd:5,ves:1250,cop:20000,without_rate:0,discounts:0,products:[{product_id:productId,name:"Acetaminofén",units:2,subtotal:5}],payments:[{currency:"USD",method:"cash",net:2},{currency:"VES",method:"mobile",net:250},{currency:"COP",method:"cash",net:8000}]};
  const shifts=[1,2,3].flatMap(n=>[0,1].map(i=>({id:crypto.randomUUID(),register_no:n,cashier_name:"caja"+n,business_day:day,started_at:day+(i?"T18:00:00-04:00":"T08:00:00-04:00"),ended_at:day+(i?"T23:00:00-04:00":"T12:00:00-04:00"),summary,closure:{revision:1,closed_at:issuedAt,summary},changed:false})));
  await context.route("**/api/login",r=>r.fulfill({json:{access_token:jwt,refresh_token:"fixture"}}));
  await context.route("https://supabase-fixture.example.com/**",async r=>{
    const path=new URL(r.request().url()).pathname; let result:unknown=[];
    if(path==="/auth/v1/user") result={user};
    if(path==="/rest/v1/profiles") result={...profile,role:"admin"};
    if(path.endsWith("/rpc/catalog")) result=catalog;
    if(path.endsWith("/rpc/register_shift_day")) result=shifts;
    await r.fulfill({json:result});
  });
  await page.goto("/"); await page.getByLabel("Nombre de usuario").fill("admin");await page.getByLabel("Contraseña").fill("fixture");await page.getByRole("button",{name:"Ingresar",exact:true}).click();
  await page.getByRole("button",{name:"Cierres diarios",exact:true}).click();await expect(page.getByText("Turno cerrado",{exact:true})).toHaveCount(6);
  await expect(page.getByRole("button",{name:"Cerrar turno",exact:true})).toHaveCount(0);
  const totals=page.locator(".currency-totals").first();
  await expect(totals).toContainText("12,00"); await expect(totals).toContainText("1.500,00"); await expect(totals).toContainText("48.000");
  const downloading=page.waitForEvent("download");await page.getByRole("button",{name:"PDF consolidado de turnos"}).click();const download=await downloading;
  await download.saveAs(testInfo.outputPath("consolidado-seis-turnos.pdf"));
});


test("catálogo sin stock oculta existencias y permite editar precios",async({context,page})=>{
  const noStockCatalog={...catalog,simple_pricing_enabled:true,settings:{...catalog.settings,stock_tracking:false,markup_percent:25},products:catalog.products.map(p=>({...p,stock:0}))};
  let saves=0;
  await context.route("**/api/login",r=>r.fulfill({json:{access_token:jwt,refresh_token:"fixture"}}));
  await context.route("https://supabase-fixture.example.com/**",async r=>{
    const path=new URL(r.request().url()).pathname;let result:unknown=[];
    if(path==="/auth/v1/user")result={user};
    if(path==="/rest/v1/profiles")result={...profile,role:"admin"};
    if(path.endsWith("/rpc/catalog"))result=noStockCatalog;
    if(path.endsWith("/rpc/save_simple_product")){
      const {data}=r.request().postDataJSON();expect(data).not.toHaveProperty("stock");expect(data).not.toHaveProperty("min_stock");
      expect(data.net_cost).toBe("7.25");expect(data.expected_markup).toBe(25);noStockCatalog.products[0].price=9.06;saves++;result=productId;
    }
    await r.fulfill({json:result});
  });
  await page.goto("/");await page.getByLabel("Nombre de usuario").fill("admin");await page.getByLabel("Contraseña").fill("fixture");await page.getByRole("button",{name:"Ingresar",exact:true}).click();
  await page.getByRole("button",{name:"Inventario",exact:true}).click();
  await expect(page.getByText("Unidades en existencia",{exact:true})).toHaveCount(0);
  await expect(page.getByRole("columnheader",{name:"Existencias",exact:true})).toHaveCount(0);
  await expect(page.getByRole("button",{name:"Ajustar",exact:true})).toHaveCount(0);
  await page.getByRole("button",{name:"Editar",exact:true}).click();
  await expect(page.getByLabel("Existencias",{exact:true})).toHaveCount(0);await expect(page.getByLabel("Stock mínimo",{exact:true})).toHaveCount(0);
  await page.getByLabel("Precio de costo USD",{exact:true}).fill("7,25");await page.getByRole("button",{name:"Guardar producto"}).click();
  await expect(page.getByRole("cell").filter({hasText:"9,06"})).toBeVisible();expect(saves).toBe(1);
});

test("calcula y guarda el precio desde costo y porcentaje y lo muestra en caja",async({context,page})=>{
  const pricedCatalog={...catalog,pricing_enabled:true,simple_pricing_enabled:true,settings:{...catalog.settings,stock_tracking:false,markup_percent:25},products:catalog.products.map(p=>({...p,stock:0,net_cost:null as number|null,markup_percent:null as number|null}))};
  let saves=0;
  await context.route("**/api/login",r=>r.fulfill({json:{access_token:jwt,refresh_token:"fixture"}}));
  await context.route("https://supabase-fixture.example.com/**",async r=>{
    const path=new URL(r.request().url()).pathname;let result:unknown=[];
    if(path==="/auth/v1/user")result={user};
    if(path==="/rest/v1/profiles")result={...profile,role:"admin"};
    if(path.endsWith("/rpc/catalog"))result=pricedCatalog;
    if(path.endsWith("/rpc/save_markup_percent")){
      const {percentage,expected}=r.request().postDataJSON();expect(percentage).toBe("30");expect(expected).toBe(25);
      pricedCatalog.settings.markup_percent=30;pricedCatalog.products[0].price=13;pricedCatalog.products[0].markup_percent=30;result=null;
    }
    if(path.endsWith("/rpc/save_simple_product")){
      const {data}=r.request().postDataJSON();
      expect(data).toMatchObject({net_cost:"10",expected_markup:25});expect(data).not.toHaveProperty("price");
      pricedCatalog.products[0].price=12.5;pricedCatalog.products[0].net_cost=10;pricedCatalog.products[0].markup_percent=25;saves++;result=productId;
    }
    await r.fulfill({json:result});
  });
  await page.goto("/");await page.getByLabel("Nombre de usuario").fill("admin");await page.getByLabel("Contraseña").fill("fixture");await page.getByRole("button",{name:"Ingresar",exact:true}).click();
  await page.getByRole("button",{name:"Inventario",exact:true}).click();await page.getByRole("button",{name:"Editar",exact:true}).click();
  await page.getByLabel("Precio de costo USD",{exact:true}).fill("10");
  await expect(page.getByLabel("Precio de venta USD",{exact:true})).toHaveValue("12.50");
  await expect(page.getByLabel("Precio de venta USD",{exact:true})).toHaveAttribute("readonly", "");
  for(const label of ["Código de barras","Principio activo","Concentración","Presentación","Categoría","Laboratorio","Lote","Vencimiento"]) await expect(page.getByLabel(label,{exact:true})).toHaveCount(0);
  await page.getByRole("button",{name:"Guardar producto",exact:true}).click();await expect(page.getByText("Producto actualizado.",{exact:true})).toBeVisible();expect(saves).toBe(1);
  const row=page.getByRole("row").filter({has:page.getByText("Acetaminofén",{exact:true})});await expect(row).toContainText("12,50");await expect(row).toContainText("25 %");
  await page.getByRole("button",{name:"Editar",exact:true}).click();await expect(page.getByLabel("Precio de costo USD",{exact:true})).toHaveValue("10");await page.getByRole("button",{name:"Cancelar",exact:true}).click();
  await page.getByRole("button",{name:"Punto de venta",exact:true}).click();await expect(page.getByText(/12,50/).first()).toBeVisible();await expect(page.getByText(/disponibles/)).toHaveCount(0);
  await page.getByRole("button",{name:"Configuración",exact:true}).click();
  await page.getByLabel("Porcentaje de ganancia (%)",{exact:true}).fill("30");await page.getByRole("button",{name:"Guardar porcentaje",exact:true}).click();
  await expect(page.getByText("Porcentaje guardado y precios con costo actualizado recalculados.",{exact:true})).toBeVisible();
  await page.getByRole("button",{name:"Inventario",exact:true}).click();await page.getByRole("button",{name:"Editar",exact:true}).click();
  await expect(page.getByLabel("Precio de venta USD",{exact:true})).toHaveValue("13.00");
  await page.getByLabel("Precio de costo USD",{exact:true}).fill("20");await expect(page.getByLabel("Precio de venta USD",{exact:true})).toHaveValue("26.00");
});


test('catálogo de cajera muestra pendientes de precio y permite recorrer todos los productos',async({context,page})=>{
 const pending={...catalog.products[0],id:'pending-id',code:'PEND',barcode:'999',name:'Medicamento sin precio',price:null,price_id:null};
 const pendingCatalog={...catalog,settings:{...catalog.settings,stock_tracking:false},products:[...catalog.products,pending,...Array.from({length:55},(_,i)=>({...pending,id:'p-'+i,code:'M'+i,name:'Medicamento pendiente '+i}))]};
 await context.route('**/api/login',r=>r.fulfill({json:{access_token:jwt,refresh_token:'fixture'}}));
 await context.route('https://supabase-fixture.example.com/**',async r=>{
  const path=new URL(r.request().url()).pathname;let result:unknown=[];
  if(path==='/auth/v1/user')result={user};if(path==='/rest/v1/profiles')result=profile;if(path.endsWith('/rpc/catalog'))result=pendingCatalog;
  await r.fulfill({json:result});
 });
 await page.goto('/');await page.getByLabel('Nombre de usuario').fill('caja1');await page.getByLabel('Contraseña').fill('fixture');await page.getByRole('button',{name:'Ingresar',exact:true}).click();
 await page.getByRole('button',{name:'Punto de venta',exact:true}).click();
 await expect(page.getByRole('button',{name:'Añadir Medicamento sin precio',exact:true})).toBeDisabled();
 await page.getByRole('button',{name:'Mostrar más productos',exact:true}).click();await expect(page.getByText('Medicamento pendiente 54',{exact:true})).toBeVisible();
 await page.getByLabel('Buscar medicamentos',{exact:true}).fill('999');await page.getByLabel('Buscar medicamentos',{exact:true}).press('Enter');
 await expect(page.getByText('El producto está pendiente de precio.',{exact:true})).toBeVisible();await expect(page.getByText('Agrega un medicamento para empezar.',{exact:true})).toBeVisible();
 await expect(page.getByText('Pendiente de precio',{exact:true}).first()).toBeVisible();
});

test('administradora abre y cierra su turno y descarga consolidado con Administración',async({context,page},testInfo)=>{
 const day=new Date().toLocaleDateString('en-CA',{timeZone:'America/Caracas'});
 const summary={sales:1,units:1,usd:5,ves:1250,cop:20000,without_rate:0,discounts:0,products:[{product_id:productId,name:'Acetaminofén',units:1,subtotal:5}],payments:[{currency:'USD',method:'cash',net:5}]};
 const shifts=[1,2,3].map(n=>({id:crypto.randomUUID(),cashier_id:'other-'+n,register_no:n,cashier_name:'caja'+n,business_day:day,started_at:issuedAt,ended_at:n===1?null:issuedAt,summary,closure:n===1?null:{revision:1,closed_at:issuedAt,summary},changed:false}));
 const adminCatalog={...catalog,admin_shifts_enabled:true};let opens=0,closes=0;
 await context.route('**/api/login',r=>r.fulfill({json:{access_token:jwt,refresh_token:'fixture'}}));
 await context.route('https://supabase-fixture.example.com/**',async r=>{
  const path=new URL(r.request().url()).pathname;let result:unknown=[];
  if(path==='/auth/v1/user')result={user};if(path==='/rest/v1/profiles')result={...profile,role:'admin'};if(path.endsWith('/rpc/catalog'))result=adminCatalog;
  if(path.endsWith('/rpc/register_shift_day'))result=shifts;
  if(path.endsWith('/rpc/open_register_shift')){const {request_id}=r.request().postDataJSON();shifts.push({id:request_id,cashier_id:userId,register_no:4,cashier_name:'administradora',business_day:day,started_at:issuedAt,ended_at:null,summary,closure:null,changed:false});opens++;result=request_id;}
  if(path.endsWith('/rpc/close_register_shift')){const {shift}=r.request().postDataJSON();const s=shifts.find(s=>s.id===shift)!;expect(s.cashier_id).toBe(userId);s.ended_at=issuedAt;s.closure={revision:1,closed_at:issuedAt,summary};closes++;result=1;}
  await r.fulfill({json:result});
 });
 await page.goto('/');await page.getByLabel('Nombre de usuario').fill('admin');await page.getByLabel('Contraseña').fill('fixture');await page.getByRole('button',{name:'Ingresar',exact:true}).click();
 await page.getByRole('button',{name:'Cierres diarios',exact:true}).click();await expect(page.getByRole('heading',{name:'Caja 1 · caja1',exact:true})).toBeVisible();
 await expect(page.getByRole('button',{name:'Cerrar turno',exact:true})).toHaveCount(0);
 await page.getByRole('button',{name:'Iniciar turno',exact:true}).click();await expect(page.getByRole('heading',{name:'Administración · administradora',exact:true})).toBeVisible();
 await expect(page.getByRole('button',{name:'Cerrar turno',exact:true})).toHaveCount(1);await page.getByRole('button',{name:'Cerrar turno',exact:true}).click();await page.getByRole('button',{name:'Confirmar cierre',exact:true}).click();
 await expect(page.getByText('Cierre del turno guardado. Ya puedes descargar su PDF.',{exact:true})).toBeVisible();
 const downloading=page.waitForEvent('download');await page.getByRole('button',{name:'PDF consolidado de turnos',exact:true}).click();const download=await downloading;await download.saveAs(testInfo.outputPath('consolidado-administracion.pdf'));
 await page.screenshot({path:testInfo.outputPath('turno-administracion.png'),fullPage:true});expect(opens).toBe(1);expect(closes).toBe(1);
});


test("calcula el cambio en pesos y restringe métodos por moneda sin editar el vuelto",async({context,page})=>{
 const methods=[{code:"cash",label:"Efectivo"},{code:"zelle",label:"Zelle"},{code:"mobile",label:"Pago móvil"},{code:"transfer",label:"Transferencia bancaria"},{code:"card",label:"Punto de venta"},{code:"transfer_co",label:"Transferencia colombiana"}];
 const current={...catalog,payment_rules_enabled:true,rate:{...catalog.rate,cop:3000},methods,settings:{...catalog.settings,stock_tracking:false}};
 let saved:any;
 await context.route("**/api/login",r=>r.fulfill({json:{access_token:jwt,refresh_token:"fixture"}}));
 await context.route("https://supabase-fixture.example.com/**",async r=>{
  const path=new URL(r.request().url()).pathname;let result:unknown=[];
  if(path==="/auth/v1/user")result={user};if(path==="/rest/v1/profiles")result=profile;
  if(path.endsWith("/rpc/catalog"))result=current;
  if(path.endsWith("/rpc/authorize_device"))result={id:crypto.randomUUID(),cashier_id:userId,issued_at:issuedAt,expires_at:new Date(Date.now()+86400000).toISOString(),rate_hours:24,stale_policy:"confirm",catalog:current};
  if(path.endsWith("/rpc/confirm_sale")){saved=r.request().postDataJSON().data;result={id:saved.id,reconciliation:false};}
  await r.fulfill({json:result});
 });
 await page.goto("/");await page.getByLabel("Nombre de usuario").fill("cajero01");await page.getByLabel("Contraseña").fill("fixture");await page.getByRole("button",{name:"Ingresar",exact:true}).click();
 await page.getByRole("button",{name:"Abrir punto de venta"}).click();await page.getByRole("button",{name:"Añadir Acetaminofén"}).click();
 const currency=page.getByLabel("Moneda",{exact:true});const method=page.getByLabel("Método",{exact:true});
 await expect(method.locator("option")).toHaveText(["Efectivo","Zelle"]);
 await currency.selectOption("VES");await expect(method.locator("option")).toHaveText(["Pago móvil","Transferencia bancaria","Punto de venta"]);
 await currency.selectOption("COP");await expect(method.locator("option")).toHaveText(["Efectivo","Transferencia colombiana"]);
 await page.getByLabel("Recibido",{exact:true}).fill("20000");await expect(page.getByLabel("Cambio estimado",{exact:true})).toHaveValue("5000");await expect(page.getByLabel("Cambio estimado",{exact:true})).toHaveAttribute("readonly","");
 await page.getByRole("button",{name:"Preparar este dispositivo",exact:true}).click();await page.getByLabel("Clave del dispositivo",{exact:true}).fill("clave local ficticia");await page.getByLabel("Confirmar clave").fill("clave local ficticia");await page.getByRole("button",{name:"Autorizar dispositivo"}).click();
 await expect(page.getByRole("button",{name:"Confirmar venta",exact:true})).toBeEnabled();await page.getByRole("button",{name:"Confirmar venta",exact:true}).click();
 await expect.poll(()=>saved?.payments).toEqual([{currency:"COP",method:"cash",amount:"20000",change_amount:"5000"}]);
});

test("dashboard muestra el turno completo de varios días y conserva importes legibles",async({context,page},testInfo)=>{
 const day=new Date().toLocaleDateString("en-CA",{timeZone:"America/Caracas"});
 const summary={sales:2,units:16,usd:22.31,ves:7001.39,cop:48345,without_rate:0,discounts:0,products:[],payments:[{currency:"VES",method:"mobile",net:7001.39},{currency:"COP",method:"cash",net:48345}]};
 const boxes=[1,2,3,4].map(n=>({register_no:n,username:n===4?"administradora":"caja"+n,summary,closure:null,changed:false}));
 await context.route("**/api/login",r=>r.fulfill({json:{access_token:jwt,refresh_token:"fixture"}}));
 await context.route("https://supabase-fixture.example.com/**",async r=>{
  const path=new URL(r.request().url()).pathname;let result:unknown=[];
  if(path==="/auth/v1/user")result={user};if(path==="/rest/v1/profiles")result={...profile,role:"admin"};if(path.endsWith("/rpc/catalog"))result=catalog;
  if(path.endsWith("/rpc/register_day"))result=boxes.map(b=>({...b,summary:{...summary,sales:1,usd:5}}));
  if(path.endsWith("/rpc/register_overview"))result=boxes.map(b=>({...b,turn:b.register_no<3?{id:"turn-"+b.register_no,cashier_name:b.username,started_at:"2026-11-14T12:29:00Z",ended_at:b.register_no===1?issuedAt:null}:null,summary:b.register_no<3?summary:{...summary,sales:0,units:0,payments:[]}}));
  if(path.endsWith("/rpc/register_shift_day"))result=[{register_no:1,ended_at:issuedAt},{register_no:2,ended_at:null}];
  await r.fulfill({json:result});
 });
 await page.goto("/");await page.getByLabel("Nombre de usuario").fill("admin");await page.getByLabel("Contraseña").fill("fixture");await page.getByRole("button",{name:"Ingresar",exact:true}).click();
 const first=page.locator(".register-grid > section").filter({has:page.getByRole("heading",{name:"Caja 1",exact:true})});
 await expect(first.getByText("Turno cerrado",{exact:true})).toBeVisible();await expect(first.getByText("2 / 16",{exact:true})).toBeVisible();await expect(first).toContainText("Totales del turno completo");await expect(first.locator(".turn-period time").first()).toHaveAttribute("datetime","2026-11-14T12:29:00Z");
 await expect(page.getByText("Turno abierto",{exact:true})).toBeVisible();await expect(page.getByText("Sin turnos registrados",{exact:true})).toHaveCount(2);
 for(const width of [1280,1024,390]){
  await page.setViewportSize({width,height:1000});
  const amounts=first.locator(".currency-total strong");await expect(amounts).toHaveText([/0,00/,/7.001,39/,/48.345/]);
  expect(await amounts.evaluateAll(nodes=>nodes.every(node=>node.scrollWidth<=node.clientWidth && node.getBoundingClientRect().height<30))).toBe(true);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await first.screenshot({path:testInfo.outputPath("dashboard-"+width+".png")});
 }
});
