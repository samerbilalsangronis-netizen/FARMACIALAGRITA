"use client";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { createColumnHelper, flexRender, getCoreRowModel, useReactTable } from "@tanstack/react-table";
import { ArrowDownToLine, FileSpreadsheet, History, Plus, ReceiptText, Search } from "lucide-react";
import { PriceList } from "./price-list";
import { decimal, displayDate, localDay, money, normalize, productFields, salePriceFromCost, type Product, type ProductField } from "@/lib/domain";
import { exportTable } from "@/lib/export";
import { absentStock, importRowsLimit, initialMapping, readInventory, reviewInventory, type InventorySource } from "@/lib/import-inventory";
import { rpc, supabase } from "@/lib/supabase";
import { accessError, type Operation } from "@/lib/use-operation";
import { Button } from "./ui/button";
import { QuickProduct, addedMessage, canAddProducts } from "./quick-product";
import { Empty, Field, Heading, Notice } from "./ui/shared";

const emptyProducts: Product[] = [];
const coreRowModel = getCoreRowModel<Product>();
const column = createColumnHelper<Product>();
const columns = [
  column.accessor("name", { header: "Producto", cell: ({ row }) => <><strong>{row.original.name}</strong><small>{row.original.code}</small></> }),
  column.accessor("price", { header: "Precio de venta USD", cell: ({ getValue }) => { const price = getValue(); return price === null ? <span className="pill warning">Pendiente de precio</span> : money(price); } }),
  column.accessor("net_cost", { header: "Costo neto USD", cell: ({ getValue }) => getValue() == null ? "—" : money(getValue()!) }),
  column.accessor("markup_percent", { header: "Ganancia sobre costo", cell: ({ getValue }) => getValue() == null ? "—" : new Intl.NumberFormat("es-VE", {maximumFractionDigits:4}).format(getValue()!) + " %" }),
  column.accessor("stock", { header: "Existencias", cell: ({ row }) => <span className={row.original.stock <= row.original.min_stock ? "pill warning" : "pill"}>{row.original.stock} unidades</span> }),
  column.accessor("active", { header: "Estado", cell: ({ getValue }) => getValue() ? "Activo" : "Inactivo" }),
];

export function Inventory({ op }: { op: Operation }) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");
  const [page, setPage] = useState(0);
  const [mode, setMode] = useState<"list" | "import" | "history" | "prices">("list");
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<Product | "new" | null>(null);
  const [adjusting, setAdjusting] = useState<Product | null>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const admin = op.profile?.role === "admin";
  const online = op.connection === "online" || op.connection === "syncing" || (op.connection === "error" && Boolean(op.catalog));
  const products = op.catalog?.products ?? emptyProducts;
  const stockTracking = op.catalog?.settings.stock_tracking !== false;
  const pricingEnabled = Boolean(op.catalog?.simple_pricing_enabled);
  const markupPercent = op.catalog?.settings.markup_percent ?? 25;
  const tableColumns = useMemo(() => columns.filter((c) => (stockTracking || c.accessorKey !== "stock") &&
    (admin && pricingEnabled || !["net_cost", "markup_percent"].includes(c.accessorKey))), [stockTracking, admin, pricingEnabled]);
  const exportFields = productFields.filter(([key]) => stockTracking || !["stock", "min_stock"].includes(key));
  const totals = useMemo(() => products.reduce((sum, p) => {
    const units = Math.max(0, p.stock);
    return { units: sum.units + units, value: sum.value.plus(new decimal(p.price ?? 0).times(units)),
      unpriced: sum.unpriced + (p.price === null ? units : 0), negative: sum.negative + (p.stock < 0 ? 1 : 0) };
  }, { units: 0, value: new decimal(0), unpriced: 0, negative: 0 }), [products]);
  const expiryLimit = localDay(Date.now() + 30 * 86400000);
  const filtered = useMemo(() => {
    const search = normalize(query.trim());
    return products.filter((p) => normalize([p.code, p.barcode, p.name, p.category, p.ingredient].join(" ")).includes(search) &&
      (filter === "all" || (filter === "unpriced" && p.price === null) || (filter === "low" && p.active && p.stock <= p.min_stock) || (filter === "inactive" && !p.active) ||
        (filter === "expiring" && p.active && p.expiration && p.expiration <= expiryLimit)));
  }, [products, query, filter, expiryLimit]);
  const index = Math.min(page, Math.max(0, Math.ceil(filtered.length / 25) - 1));
  const visibleProducts = useMemo(() => filtered.slice(index * 25, index * 25 + 25), [filtered, index]);
  const table = useReactTable({
    data: visibleProducts, columns: tableColumns, getCoreRowModel: coreRowModel, autoResetPageIndex: false,
  });

  async function refresh(text: string) { setMessage(text); setError(""); setEditing(null); setAdjusting(null); await op.sync(true); }

  return <>
    <div className="top-actions"><Heading label="CATÁLOGO" title="Inventario de medicamentos">Consulta el catálogo, actualiza precios o agrega productos desde un archivo.</Heading>
      {admin && <div className="actions">
        <Button variant="outline" onClick={() => setMode(mode === "prices" ? "list" : "prices")}><ReceiptText size={17} /> Lista de precios</Button>
        {online && <>
          <Button variant="outline" onClick={() => setMode(mode === "history" ? "list" : "history")}><History size={17} /> Historial</Button>
          <Button variant="outline" onClick={() => setMode(mode === "import" ? "list" : "import")}><FileSpreadsheet size={17} /> Importar archivo</Button>
          <Button onClick={() => { setMode("list"); setEditing("new"); }}><Plus size={18} /> Nuevo producto</Button>
        </>}
      </div>}
      {canAddProducts(op) && online && !adding && <div className="actions"><Button onClick={() => { setAdding(true); setMessage(""); }}><Plus size={18} /> Agregar producto</Button></div>}
    </div>
    {adding && canAddProducts(op) && <QuickProduct op={op} onCancel={() => setAdding(false)} onDone={(p) => { setAdding(false); setMessage(addedMessage(p)); setQuery(p.name); setPage(0); }} />}
    {admin && stockTracking && <div className="stats-grid">
      <section className="card stack"><span>Unidades en existencia</span><strong className="inventory-total-value">{new Intl.NumberFormat("es-VE").format(totals.units)}</strong><small>Todos los productos con saldo positivo, incluidos los inactivos.</small></section>
      <section className="card stack"><span>Valor del inventario en USD</span><strong className="inventory-total-value">{money(totals.value.toFixed(2))}</strong><small>Existencias × precio de venta actual. Total general, independiente del filtro.</small>
        {totals.unpriced > 0 && <Notice>{totals.unpriced} unidades sin precio están pendientes de valorar.</Notice>}
        {totals.negative > 0 && <Notice>{totals.negative} productos con saldo negativo requieren conciliación y no suman existencias.</Notice>}
      </section>
    </div>}
    {!stockTracking && <Notice success>Catálogo sin control de existencias. Las ventas no dependen del stock; los productos activos necesitan un precio de venta en USD.</Notice>}
    {message && <Notice success>{message}</Notice>}
    {error && <Notice>{error}</Notice>}
    {mode === "prices" && admin && <PriceList op={op} close={() => setMode("list")} />}
    {mode === "import" && admin && online ? <ImportWizard stockTracking={stockTracking} products={products} onDone={async () => { await op.sync(true); }} />
      : mode === "history" && admin && online ? <InventoryHistory /> : <>
        {editing === "new" && admin && <ProductForm pricingEnabled={pricingEnabled} markupPercent={markupPercent} online={online}
          onCancel={() => setEditing(null)} onSaved={refresh} />}
        <section className="card">
          <div className="toolbar">
            <div className="search"><Search size={17} /><input aria-label="Filtrar inventario" placeholder="Buscar producto o código…" value={query} onChange={(e) => { setQuery(e.target.value); setPage(0); }} /></div>
            <select aria-label="Estado de inventario" value={filter} onChange={(event) => { setFilter(event.target.value); setPage(0); }}>
              <option value="all">Todos los productos</option><option value="unpriced">Pendientes de precio</option>{stockTracking && <option value="low">Bajo stock</option>}<option value="inactive">Inactivos</option>
            </select>
            {admin && <Button variant="outline" onClick={() => void exportTable("inventario", exportFields.map(([, label]) => label), filtered.map((p) => exportFields.map(([field]) => p[field]))).catch((e) => setError(accessError(e)))}><ArrowDownToLine size={17} /> Exportar CSV</Button>}
          </div>
          {filtered.length === 0 ? <Empty>No hay medicamentos para este filtro.</Empty> : <div className="table-scroll inventory-table"><table>
            <thead>{table.getHeaderGroups().map((group) => <tr key={group.id}>{group.headers.map((head) => <th key={head.id}>{flexRender(head.column.columnDef.header, head.getContext())}</th>)}{admin && online && <th>Acciones</th>}</tr>)}</thead>
            <tbody>{table.getRowModel().rows.map((row) => {
              const isEditing = editing !== "new" && editing?.id === row.original.id;
              const isAdjusting = adjusting?.id === row.original.id;
              return <Fragment key={row.original.id}>
                <tr className={isEditing || isAdjusting ? "inventory-editing" : undefined}>
                  {row.getVisibleCells().map((cell) => <td key={cell.id}>{flexRender(cell.column.columnDef.cell, cell.getContext())}</td>)}
                  {admin && online && <td><div className="actions">
                    <Button variant="ghost" aria-expanded={isEditing} onClick={() => { setEditing(isEditing ? null : row.original); setAdjusting(null); }}>Editar</Button>
                    {stockTracking && <Button variant="ghost" aria-expanded={isAdjusting} onClick={() => { setAdjusting(isAdjusting ? null : row.original); setEditing(null); }}>Ajustar</Button>}
                  </div></td>}
                </tr>
                {isEditing && editing && admin && <tr className="inventory-editing">
                  <td colSpan={tableColumns.length + (online ? 1 : 0)}>
                    <ProductForm pricingEnabled={pricingEnabled} markupPercent={markupPercent} product={editing} online={online} onCancel={() => setEditing(null)} onSaved={refresh} />
                  </td>
                </tr>}
                {stockTracking && isAdjusting && adjusting && admin && <tr className="inventory-editing"><td colSpan={tableColumns.length + (online ? 1 : 0)}>
                  <InventoryAdjustment product={adjusting} online={online} onCancel={() => setAdjusting(null)} onSaved={refresh} />
                </td></tr>}
              </Fragment>;
            })}</tbody>
          </table></div>}
          {filtered.length > 25 && <div className="toolbar"><Button variant="outline" disabled={index === 0} onClick={() => setPage(index - 1)}>Anterior</Button><span>{index + 1} de {Math.ceil(filtered.length / 25)}</span><Button variant="outline" disabled={(index + 1) * 25 >= filtered.length} onClick={() => setPage(index + 1)}>Siguiente</Button></div>}
        </section>
      </>}
  </>;
}

function InventoryAdjustment({ product, online, onSaved, onCancel }: { product: Product; online: boolean; onSaved: (text: string) => Promise<void>; onCancel: () => void }) {
  const title = useRef<HTMLHeadingElement>(null);
  const saving = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => { title.current?.focus({ preventScroll: true }); title.current?.scrollIntoView({ block: "nearest" }); }, []);
  return <section className="card stack inventory-editor">
    <h2 tabIndex={-1} ref={title}>Ajustar existencias de {product.name}</h2>
    <p className="muted">Saldo registrado {product.stock}. Usa una cantidad positiva para entradas y negativa para salidas.</p>
    {!online && <Notice>Conéctate a internet para guardar este ajuste.</Notice>}
    {error && <Notice>{error}</Notice>}
    <form className="form-grid" onSubmit={async (event) => {
      event.preventDefault(); if (!online || saving.current) return;
      const data = new FormData(event.currentTarget);
      const delta = Number(data.get("delta"));
      if (!Number.isSafeInteger(delta) || delta === 0) { setError("Indica una cantidad entera distinta de cero."); return; }
      saving.current = true; setBusy(true); setError("");
      try { await rpc("adjust_inventory", { product: product.id, delta, reason: String(data.get("reason")) }); await onSaved("Movimiento guardado en el inventario."); }
      catch (error) { setError(accessError(error)); }
      finally { saving.current = false; setBusy(false); }
    }}>
      <Field label="Cantidad de ajuste"><input name="delta" type="number" step="1" required /></Field>
      <Field label="Motivo"><input name="reason" required minLength={3} maxLength={500} /></Field>
      <div className="actions"><Button type="submit" disabled={!online || busy}>{busy ? "Guardando…" : "Registrar ajuste"}</Button><Button variant="ghost" disabled={busy} onClick={onCancel}>Cancelar</Button></div>
    </form>
  </section>;
}

function ProductForm({ product, online, pricingEnabled, markupPercent, onSaved, onCancel }: { product?: Product; pricingEnabled: boolean; markupPercent: number; online: boolean; onSaved: (text: string) => Promise<void>; onCancel: () => void }) {
  const [name, setName] = useState(product?.name ?? "");
  const [netCost, setNetCost] = useState(String(product?.net_cost ?? ""));
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const title = useRef<HTMLHeadingElement>(null);
  let calculated = ""; let calculationError = "";
  const hasCost = netCost.trim() !== "";
  if (hasCost) { try { calculated = salePriceFromCost(netCost, String(markupPercent)); } catch (e) { calculationError = accessError(e); } }
  else if (product?.net_cost == null && product?.price != null) calculated = String(product.price);
  useEffect(() => {
    if (!product || !title.current) return;
    title.current.focus({ preventScroll: true });
    title.current.scrollIntoView({ block: "nearest", inline: "start" });
  }, [product]);
  return <section className={product ? "card stack inventory-editor" : "card stack"}>
    <h2 ref={title} tabIndex={product ? -1 : undefined}>{product ? "Editar " + product.name : "Registrar medicamento"}</h2>
    {!pricingEnabled && <Notice>La configuración de precios simplificados aún no está disponible. Actualiza la aplicación después de aplicar la migración 010.</Notice>}
    {!online && <Notice>Conéctate a internet para guardar el producto.</Notice>}
    {error && <Notice>{error}</Notice>}
    <form className="stack" onSubmit={async (event) => {
      event.preventDefault();
      if (!online || !pricingEnabled || saving.current) return;
      if (calculationError) { setError(calculationError); return; }
      if ((!product || product.net_cost != null) && !hasCost) { setError("Introduce un precio de costo válido."); return; }
      saving.current = true; setBusy(true); setError("");
      try {
        await rpc("save_simple_product", { data: { ...(product ? { id: product.id } : {}), name: name.trim(),
          ...(hasCost ? { net_cost: netCost.trim().replace(",", ".") } : {}), expected_markup: markupPercent }, expected: product?.updated_at ?? null });
        await onSaved(product ? "Producto actualizado." : "Producto registrado.");
      } catch (e) { setError(accessError(e)); }
      finally { saving.current = false; setBusy(false); }
    }}>
      <div className="form-grid">
        <Field label="Nombre"><input value={name} onChange={(e) => setName(e.target.value)} required maxLength={200} /></Field>
        <Field label="Precio de costo USD"><input inputMode="decimal" value={netCost} onChange={(e) => setNetCost(e.target.value)} required={!product || product.net_cost != null} placeholder="Introduce el costo neto" /></Field>
        <Field label="Precio de venta USD"><input value={calculated} readOnly placeholder="Se calcula automáticamente" /></Field>
      </div>
      <p className="muted">Ganancia general: {markupPercent} % sobre el costo. Puedes cambiarla en Configuración. El precio de venta se calcula automáticamente al escribir el costo y se publica al guardar.</p>
      {product && product.net_cost == null && <p className="muted">Este producto todavía no tiene costo registrado. Conserva su precio de venta actual hasta que introduzcas el costo.</p>}
      <div className="actions"><Button type="submit" disabled={!online || !pricingEnabled || busy}>{busy ? "Guardando…" : "Guardar producto"}</Button><Button variant="ghost" disabled={busy} onClick={onCancel}>Cancelar</Button></div>
    </form>
  </section>;
}

const phases = ["Archivo", "Columnas", "Identificación", "Confirmación", "Resultado"];
const statuses = { new: "Nuevo", update: "Actualizar", duplicate: "Posible duplicado", error: "Error", skip: "Sin cambios" };

function ImportWizard({ products, stockTracking, onDone }: { products: Product[]; stockTracking: boolean; onDone: () => Promise<void> }) {
  const [step, setStep] = useState(0);
  const [source, setSource] = useState<(InventorySource & { name: string }) | null>(null);
  // Importación diaria: deja cada producto con la existencia del archivo (ajuste auditado).
  const [syncStock, setSyncStock] = useState(stockTracking);
  // El listado del programa principal solo trae lo que tiene existencia: lo que falta queda en cero.
  const [zeroAbsent, setZeroAbsent] = useState(true);
  const chunkIds = useRef(new Map<string, string>());
  const chunkId = (key: string) => { const id = chunkIds.current.get(key) ?? crypto.randomUUID(); chunkIds.current.set(key, id); return id; };
  const [mapping, setMapping] = useState<ReturnType<typeof initialMapping>>({});
  const [selected, setSelected] = useState(new Set<ProductField>(productFields.map(([field]) => field)));
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ created: number; updated: number; stock: number; missing: number } | null>(null);
  const [reviewed, setReviewed] = useState<ReturnType<typeof reviewInventory>>([]);
  const [attempt, setAttempt] = useState("");
  const [omitted, setOmitted] = useState(new Set<number>());
  const importFields = productFields.filter(([key]) => stockTracking || !["stock", "min_stock"].includes(key));
  const review = useMemo(() => {
    const fields = { ...mapping };
    if (!stockTracking) { delete fields.stock; delete fields.min_stock; }
    return reviewInventory(source?.rows ?? [], fields, selected, products, stockTracking && syncStock && fields.stock !== undefined);
  }, [source, mapping, selected, products, stockTracking, syncStock]);
  const syncing = stockTracking && syncStock && mapping.stock !== undefined;
  const absent = useMemo(() => syncing && zeroAbsent && source ? absentStock(products, review) : [], [syncing, zeroAbsent, source, products, review]);
  const shownReview = step === 4 ? reviewed : review;
  // Solo se listan las filas con algo que hacer o revisar; con miles de artículos la tabla completa es lenta.
  const pending = useMemo(() => shownReview.filter((r) => r.status !== "skip" || r.stockChange || r.droppedBarcode), [shownReview]);
  const tableLimit = 300;
  const valid = shownReview.filter((r) => (r.status === "new" || r.status === "update") && !omitted.has(r.index));
  const stockRows = shownReview.filter((r) => r.stock && !omitted.has(r.index));
  const stockChanges = stockRows.filter((r) => r.stockChange).length;
  const missingColumns = ["code", "name"].some((field) => mapping[field as ProductField] === undefined);
  const mapped = Object.values(mapping).filter((index) => index !== undefined);
  const repeatedColumn = new Set(mapped).size !== mapped.length;

  async function execute() {
    if (!source || (!valid.length && !stockRows.length && !absent.length) || busy) return;
    setBusy(true); setError("");
    try {
      // Se envía por lotes para listados grandes. Cada lote tiene su identificador:
      // si se corta la conexión, reintentar no duplica lo ya aplicado.
      const outcome = { created: 0, updated: 0, stock: 0, missing: 0 };
      const products = valid.map(({ data, expected }) => ({ data, expected }));
      for (let i = 0; i < products.length; i += 250) {
        const part = await rpc<{ created: number; updated: number }>("import_products", {
          import_id: chunkId(attempt + ":productos:" + i), filename: source.name, rows: products.slice(i, i + 250),
        });
        outcome.created += part.created; outcome.updated += part.updated;
      }
      const stocks = [...stockRows.map((r) => r.stock!), ...absent.map(({ code, stock }) => ({ code, stock }))];
      for (let i = 0; i < stocks.length; i += 1000) {
        const part = await rpc<{ stock_updated: number; missing: number }>("sync_stock", {
          import_id: chunkId(attempt + ":existencias:" + i), filename: "Existencias · " + source.name, rows: stocks.slice(i, i + 1000),
        });
        outcome.stock += part.stock_updated; outcome.missing += part.missing;
      }
      setReviewed(review);
      setResult(outcome);
      setStep(4);
      await onDone();
    } catch (error) {
      const message = accessError(error);
      if (!/cambió después de la revisión/.test(message)) { setError(message); return; }
      // Otro equipo o una importación anterior cambió el inventario: nunca se duplica, se recarga y se repite.
      await onDone().catch(() => undefined);
      setSource(null); setStep(0);
      setError("El inventario cambió mientras revisabas el archivo (otra importación o una edición). Ya lo recargué: vuelve a seleccionar el Excel. No se duplicó nada.");
    } finally { setBusy(false); }
  }

  return <section className="card stack">
    <h2>Importación de inventario</h2>
    <ol className="steps">{phases.map((phase, i) => <li key={phase} aria-current={i === step ? "step" : undefined}><b>{i + 1}</b> {phase}</li>)}</ol>
    {error && <Notice>{error}</Notice>}
    {step === 0 && <><p>Selecciona el <b>Listado de artículos en PDF</b> del sistema principal, o un Excel o CSV con encabezados. Para Excel se usa la primera hoja. Hasta {importRowsLimit.toLocaleString("es-VE")} artículos.</p>
      {stockTracking && <p className="muted">Para la importación diaria, exporta el listado del día y súbelo aquí: se crean los artículos nuevos, se actualizan nombres, códigos y precios, y cada producto queda con la existencia del archivo.</p>}
      <Field label="Archivo de inventario"><input type="file" accept=".pdf,.csv,.xls,.xlsx" disabled={busy} onChange={async (e) => {
        const file = e.target.files?.[0]; if (!file) return;
        setBusy(true); setError("");
        try {
          const workbook = await readInventory(file);
          setSource({ name: file.name.slice(0, 255), ...workbook }); setMapping(initialMapping(workbook.headers)); chunkIds.current.clear();
          setAttempt(crypto.randomUUID()); setOmitted(new Set()); setStep(1);
        } catch (error) { setError(accessError(error)); } finally { setBusy(false); }
      }} /></Field></>}
    {step === 1 && source && <>
      <Notice success>{source.rows.length.toLocaleString("es-VE")} artículos leídos de {source.name}{source.issuedAt ? " · listado al " + source.issuedAt : ""}.</Notice>
      {source.issuedAt && !source.issuedAt.startsWith(localDay().split("-").reverse().join("-")) && <Notice>El listado no es de hoy. Las existencias quedarán como estaban el {source.issuedAt}.</Notice>}
      {!!source.ignored?.length && <Notice>{source.ignored.length} renglones del PDF no se pudieron leer y se omitirán: {source.ignored.slice(0, 3).join(" · ")}{source.ignored.length > 3 ? "…" : ""}</Notice>}
      <p>Relaciona cada columna. En el listado del sistema principal, «USD» es el precio de venta; «PMVP» (bolívares) y «COP» se calculan con la tasa y no se importan. Si tienes precios, usa USD con punto o coma decimal y para vencimientos usa AAAA-MM-DD.</p>
      <div className="form-grid">{importFields.map(([field, label]) => <Field key={field} label={label}>
        <select value={mapping[field] ?? ""} onChange={(e) => setMapping({ ...mapping, [field]: e.target.value === "" ? undefined : Number(e.target.value) })}>
          <option value="">Sin asignar</option>{source.headers.map((head, i) => <option key={i} value={i}>{i + 1}. {head || "Sin encabezado"}</option>)}
        </select></Field>)}</div>
      <div className="table-scroll"><table><thead><tr>{source.headers.map((head, i) => <th key={i}>{head || "—"}</th>)}</tr></thead>
        <tbody>{source.rows.slice(0, 3).map((row, i) => <tr key={i}>{source.headers.map((_, j) => <td key={j}>{row[j]}</td>)}</tr>)}</tbody></table></div>
      {(missingColumns || repeatedColumn) && <Notice>Asigna código y nombre a columnas distintas. Cada columna se usa una sola vez.</Notice>}
    </>}
    {step === 2 && <>
      <p>Se identifica cada medicamento por su código interno. Los códigos de barras en conflicto se omiten.</p>
      <div className="check-grid">{importFields.filter(([field]) => !["code", "stock"].includes(field) && mapping[field] !== undefined).map(([field, label]) =>
        <label key={field} className="checkline"><input type="checkbox" checked={selected.has(field)} onChange={(e) => {
          const next = new Set(selected); if (e.target.checked) next.add(field); else next.delete(field); setSelected(next);
        }} /> Actualizar {label.toLowerCase()}</label>)}</div>
      <p>Los productos nuevos sin precio quedan pendientes y fuera de caja hasta que registres un precio en USD.</p>
      {stockTracking && mapping.stock !== undefined && <label className="check-line"><input type="checkbox" checked={syncStock} onChange={(e) => setSyncStock(e.target.checked)} />
        <span><b>Actualizar existencias con las del archivo</b><small>Importación diaria: cada producto del archivo queda con su existencia y la diferencia se guarda como ajuste en el historial. </small></span></label>}
      {syncing && <label className="check-line"><input type="checkbox" checked={zeroAbsent} onChange={(e) => setZeroAbsent(e.target.checked)} />
        <span><b>Poner en cero lo que no está en el archivo</b><small>El listado del programa principal solo trae los artículos con existencia. Desmárcalo si subes un archivo parcial.</small></span></label>}
      <Notice>{!stockTracking ? "Se importan productos y precios; las columnas de existencias y stock mínimo se omiten." : syncing ? stockChanges + " productos existentes cambiarán su existencia" + (absent.length ? " y " + absent.length + " que no están en el archivo quedarán en cero." : ".") : "Las existencias importadas solo se aplican a productos nuevos. Las diferencias de productos existentes requieren un ajuste de inventario auditado."}</Notice>
    </>}
    {(step === 2 || step === 3) && <div className="table-scroll tall"><table>
      <thead><tr>{step === 3 && <th>Aplicar</th>}<th>Fila</th><th>Producto</th><th>Estado</th><th>Detalle</th></tr></thead>
      <tbody>{pending.slice(0, tableLimit).map((r) => <tr key={r.index}>
        {step === 3 && <td><input type="checkbox" aria-label={"Aplicar fila " + r.index} disabled={busy || (!["new", "update"].includes(r.status) && !r.stockChange)}
          checked={(["new", "update"].includes(r.status) || Boolean(r.stockChange)) && !omitted.has(r.index)} onChange={(e) => {
            const next = new Set(omitted); if (e.target.checked) next.delete(r.index); else next.add(r.index); setOmitted(next);
          }} /></td>}
        <td>{r.index}</td><td>{r.code} {r.name}</td><td>{r.status === "skip" && r.stockChange ? "Solo existencia" : statuses[r.status as keyof typeof statuses]}</td>
        <td>{r.problems}{r.changes.map((change) => <small key={change.field}>{change.label} · {change.before || "vacío"} → {change.after || "vacío"}</small>)}
          {r.heldStock && <small>Existencia propuesta de {r.heldStock} reservada para conciliación.</small>}
          {r.stockChange && <small>Existencia · {r.stockChange.before} → {r.stockChange.after}</small>}
          {r.droppedBarcode && <small>Código de barras {r.droppedBarcode} repetido: el artículo entra sin él.</small>}</td>
      </tr>)}
      {absent.slice(0, Math.max(0, tableLimit - pending.length)).map((p) => <tr key={"cero-" + p.code}>{step === 3 && <td />}<td>—</td><td>{p.code} {p.name}</td><td>No está en el archivo</td>
        <td><small>Existencia · {p.before} → 0</small></td></tr>)}</tbody></table></div>}
    {(step === 2 || step === 3) && <p className="muted">{pending.length + absent.length ? (pending.length + absent.length).toLocaleString("es-VE") + " filas con cambios o avisos" + (pending.length + absent.length > tableLimit ? "; se muestran las primeras " + tableLimit + " y se aplican todas" : "") : "No hay cambios"}. {(review.length - pending.length).toLocaleString("es-VE")} artículos sin cambios no se listan.</p>}
    {step === 3 && <p>{valid.length} productos nuevos o con cambios{stockRows.length ? " y " + stockChanges + " existencias por actualizar" : ""}{absent.length ? ", " + absent.length + " quedarán en cero" : ""}. Cada lote se aplica completo o se revierte si hay un conflicto; si se corta la conexión, vuelve a confirmar sin riesgo de duplicar.</p>}
    {step === 4 && result && <>
      <Notice success>{result.created} productos nuevos, {result.updated} actualizados{result.stock || stockRows.length ? ", " + result.stock + " existencias actualizadas" : ""} y {reviewed.length - result.created - result.updated} sin cambios de datos.</Notice>
      <p>{reviewed.filter((r) => r.status === "duplicate").length} posibles duplicados y {reviewed.filter((r) => r.status === "error").length} filas con errores.</p>
      <Button variant="outline" onClick={() => void exportTable("resultado-importacion", ["Fila", "Código", "Producto", "Estado", "Errores", "Existencia por conciliar"],
        reviewed.map((r) => [r.index, r.code, r.name, omitted.has(r.index) ? "Omitida" : statuses[r.status as keyof typeof statuses], r.problems, r.heldStock]))}>Descargar resultado</Button>
    </>}
    <div className="actions">
      {step > 0 && step < 4 && <Button variant="ghost" disabled={busy} onClick={() => setStep(step - 1)}>Atrás</Button>}
      {step > 0 && step < 3 && <Button disabled={step === 1 && (missingColumns || repeatedColumn)} onClick={() => setStep(step + 1)}>Continuar</Button>}
      {step === 3 && <Button disabled={busy || (!valid.length && !stockRows.length && !absent.length)} onClick={() => void execute()}>{busy ? "Importando…" : "Confirmar importación"}</Button>}
      {step === 4 && <Button onClick={() => { setResult(null); setSource(null); setReviewed([]); setStep(0); chunkIds.current.clear(); }}>Importar otro archivo</Button>}
    </div>
  </section>;
}

type Movement = { id: string; product_id: string; kind: string; delta: number; stock_after: number; note: string; created_at: string; products: { code: string; name: string } };
type ImportRun = { id: string; filename: string; created_at: string; summary: { created: number; updated: number }; profiles: { username: string } | null };
function InventoryHistory() {
  const [rows, setRows] = useState<Movement[]>([]);
  const [imports, setImports] = useState<ImportRun[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");
  async function load() {
    try {
      const client = supabase();
      const [movements, batches] = await Promise.all([
        client.from("inventory_movements").select("id,product_id,kind,delta,stock_after,note,created_at,products(code,name)").order("created_at", { ascending: false }).limit(300),
        client.from("inventory_imports").select("id,filename,created_at,summary,profiles(username)").order("created_at", { ascending: false }).limit(100),
      ]);
      if (movements.error || batches.error) throw new Error(movements.error?.message ?? batches.error?.message);
      setRows(movements.data as unknown as Movement[]); setImports(batches.data as unknown as ImportRun[]); setLoaded(true);
    } catch (error) { setError(accessError(error)); }
  }
  return <>
    <section className="card stack"><div className="section-title"><div><h2>Movimientos de inventario</h2><p>Últimos 300 movimientos registrados.</p></div><Button variant="outline" onClick={() => void load()}>{loaded ? "Actualizar" : "Cargar historial"}</Button></div>
      {error && <Notice>{error}</Notice>}
      {loaded && (rows.length ? <div className="table-scroll"><table><thead><tr><th>Fecha</th><th>Producto</th><th>Tipo</th><th>Variación</th><th>Saldo</th><th>Motivo</th></tr></thead>
        <tbody>{rows.map((m) => <tr key={m.id}><td>{displayDate(m.created_at)}</td><td>{m.products?.name}</td><td>{({initial:"Inicial",sale:"Venta",void:"Anulación",adjustment:"Ajuste",entry:"Entrada"} as Record<string,string>)[m.kind]}</td><td>{m.delta}</td><td>{m.stock_after}</td><td>{m.note}</td></tr>)}</tbody></table></div> : <Empty>No hay movimientos registrados.</Empty>)}
    </section>
    {loaded && <section className="card stack"><h2>Importaciones anteriores</h2>
      {imports.length ? <div className="table-scroll"><table><thead><tr><th>Fecha</th><th>Archivo</th><th>Usuario</th><th>Nuevos</th><th>Actualizados</th></tr></thead>
        <tbody>{imports.map((m) => <tr key={m.id}><td>{displayDate(m.created_at)}</td><td>{m.filename}</td><td>{m.profiles?.username}</td><td>{m.summary.created}</td><td>{m.summary.updated}</td></tr>)}</tbody></table></div> : <Empty>No hay importaciones registradas.</Empty>}
    </section>}
  </>;
}
