"use client";
import { useMemo, useState } from "react";
import { ArrowDownToLine, FileText } from "lucide-react";
import { currentBrand, pharmacyDisplayName } from "@/lib/brand";
import { displayDate } from "@/lib/domain";
import { exportTable } from "@/lib/export";
import { formatAmount, priceListPdf, priceRows } from "@/lib/price-list";
import { accessError, type Operation } from "@/lib/use-operation";
import { Button } from "./ui/button";
import { Notice } from "./ui/shared";

/** Lista de precios del día en Bs., USD y COP con la tasa registrada. Funciona también sin conexión. */
export function PriceList({ op, close }: { op: Operation; close: () => void }) {
  const catalog = op.catalog;
  const rate = catalog?.rate ?? null;
  const stock = catalog?.settings.stock_tracking !== false;
  const [onlyInStock, setOnlyInStock] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const rows = useMemo(() => rate && catalog ? priceRows(catalog.products, rate, stock && onlyInStock) : [], [catalog, rate, stock, onlyInStock]);
  const name = "lista-de-precios-" + new Date().toLocaleDateString("en-CA", { timeZone: "America/Caracas" });

  async function download(format: "pdf" | "xlsx") {
    if (!rate || !rows.length || busy) return;
    setBusy(true); setError("");
    try {
      if (format === "pdf") {
        const pdf = await priceListPdf({ rows, rate, stock, issuedAt: new Date(), rif: currentBrand().rif,
          pharmacy: pharmacyDisplayName(catalog?.settings.pharmacy_name) });
        pdf.save(name + ".pdf");
      } else {
        await exportTable(name, ["C. Art", "Descripción", "PMVP Bs.", "USD", "COP", ...(stock ? ["Exist."] : []), "Cod. Barra", "Clase"],
          rows.map((r) => [r.code, r.name, Number(r.bs), Number(r.usd), Number(r.cop), ...(stock ? [r.stock] : []), r.barcode, r.category]), "xlsx");
      }
    } catch (e) { setError(accessError(e)); } finally { setBusy(false); }
  }

  return <section className="card stack" aria-label="Lista de precios">
    <div className="section-title"><div><h2>Lista de precios del día</h2>
      <p>Cada artículo activo con su precio en bolívares, dólares y pesos, calculado con la tasa registrada.</p></div></div>
    {error && <Notice>{error}</Notice>}
    {rate ? <div className="list-line"><span>Tasa del día · {displayDate(rate.created_at)}</span>
      <strong>1 USD = {formatAmount(String(rate.ves))} Bs. · {formatAmount(String(rate.cop))} COP</strong></div> :
      <Notice>Registra primero la tasa del día en Configuración.</Notice>}
    <small>Para usar otra tasa, regístrala en Configuración → Tasas y vuelve a descargar la lista. Los productos sin precio o inactivos no aparecen.</small>
    {stock && <label className="check-line"><input type="checkbox" checked={onlyInStock} onChange={(e) => setOnlyInStock(e.target.checked)} />
      <span><b>Solo artículos con existencia</b></span></label>}
    <p><b>{rows.length.toLocaleString("es-VE")}</b> artículos en la lista.</p>
    <div className="actions">
      <Button disabled={!rate || !rows.length || busy} onClick={() => void download("pdf")}><FileText size={17} /> {busy ? "Preparando…" : "Descargar PDF"}</Button>
      <Button variant="outline" disabled={!rate || !rows.length || busy} onClick={() => void download("xlsx")}><ArrowDownToLine size={17} /> Excel</Button>
      <Button variant="ghost" onClick={close}>Cerrar</Button>
    </div>
  </section>;
}
