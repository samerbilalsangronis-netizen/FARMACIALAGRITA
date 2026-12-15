import Decimal from "decimal.js";
import type { Product, Rate } from "./domain";

// Misma configuración que domain.ts (sin importarlo, para poder probar este módulo en Node).
const decimal = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });

// Lista de precios del día: cada artículo en bolívares, dólares y pesos con la tasa registrada,
// con el mismo orden de columnas que el «Listado de artículos» del sistema principal.

export type PriceRow = { code: string; name: string; bs: string; usd: string; cop: string; stock: number; barcode: string; category: string };

const two = new Intl.NumberFormat("es-VE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const whole = new Intl.NumberFormat("es-VE");
export const formatAmount = (value: string) => two.format(Number(value));

export function priceRows(products: Product[], rate: Rate, onlyInStock = false): PriceRow[] {
  return products
    .filter((p) => p.active && p.price !== null && (!onlyInStock || p.stock > 0))
    .sort((a, b) => a.name.localeCompare(b.name, "es", { sensitivity: "base" }) || a.code.localeCompare(b.code))
    .map((p) => {
      const usd = new decimal(p.price!);
      return { code: p.code, name: p.name, usd: usd.toFixed(2), bs: usd.times(rate.ves).toDecimalPlaces(2).toFixed(2),
        cop: usd.times(rate.cop).toDecimalPlaces(2).toFixed(2), stock: p.stock, barcode: p.barcode ?? "", category: p.category ?? "" };
    });
}

type Options = { rows: PriceRow[]; rate: Rate; pharmacy: string; rif?: string; stock: boolean; issuedAt: Date };

export async function priceListPdf({ rows, rate, pharmacy, rif, stock, issuedAt }: Options) {
  const { jsPDF } = await import("jspdf");
  const pdf = new jsPDF({ unit: "mm", format: "a4" });
  const left = 10;
  const columns = [
    { label: "C. Art", width: 15 }, { label: "Descripción", width: stock ? 64 : 76 },
    { label: "PMVP Bs.", width: 23, right: true }, { label: "USD", width: 14, right: true }, { label: "COP", width: 23, right: true },
    ...(stock ? [{ label: "Exist.", width: 12, right: true }] : []),
    { label: "Cod. Barra", width: 25 }, { label: "Clase", width: 14 },
  ];
  const date = issuedAt.toLocaleString("es-VE", { timeZone: "America/Caracas", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }).replace(",", "");
  const rateDate = new Date(rate.created_at).toLocaleString("es-VE", { timeZone: "America/Caracas", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }).replace(",", "");
  const rowHeight = 4.6;
  const top = 34;
  const bottom = 287;
  const perPage = Math.floor((bottom - top) / rowHeight);
  const pages = Math.max(1, Math.ceil(rows.length / perPage));

  for (let page = 0; page < pages; page++) {
    if (page) pdf.addPage();
    pdf.setFont("helvetica", "bold"); pdf.setFontSize(12);
    pdf.text(pharmacy.toUpperCase(), 105, 12, { align: "center" });
    pdf.setFontSize(9.5);
    pdf.text("LISTA DE PRECIOS AL: " + date, 105, 18, { align: "center" });
    pdf.setFont("helvetica", "normal"); pdf.setFontSize(8);
    pdf.text("Tasa del día: 1 USD = " + formatAmount(String(rate.ves)) + " Bs. · " + formatAmount(String(rate.cop)) + " COP (registrada el " + rateDate + ")" + (rif ? " · RIF " + rif : ""), 105, 23, { align: "center" });
    // Encabezado de la tabla.
    pdf.setFillColor(232, 236, 240); pdf.rect(left, 26.5, 190, 6, "F");
    pdf.setFont("helvetica", "bold"); pdf.setFontSize(7.5);
    let x = left;
    for (const c of columns) { pdf.text(c.label, c.right ? x + c.width - 1 : x + 1, 30.6, c.right ? { align: "right" } : undefined); x += c.width; }
    pdf.setFont("helvetica", "normal"); pdf.setFontSize(7.2);
    rows.slice(page * perPage, page * perPage + perPage).forEach((r, i) => {
      const y = top + i * rowHeight + 2.6;
      if (i % 2) { pdf.setFillColor(246, 248, 250); pdf.rect(left, y - 3.3, 190, rowHeight, "F"); }
      const values = [r.code, r.name, formatAmount(r.bs), formatAmount(r.usd), formatAmount(r.cop), ...(stock ? [whole.format(r.stock)] : []), r.barcode, r.category];
      let cx = left;
      columns.forEach((c, j) => {
        let text = values[j];
        // Recorta el texto que no cabe en su columna para no invadir la siguiente.
        while (text.length > 1 && pdf.getTextWidth(text) > c.width - 2) text = text.slice(0, -2) + "…";
        pdf.text(text, c.right ? cx + c.width - 1 : cx + 1, y, c.right ? { align: "right" } : undefined);
        cx += c.width;
      });
    });
    pdf.setFontSize(7); pdf.setTextColor(110);
    pdf.text(rows.length + " artículos · Precios en USD convertidos con la tasa del día", left, 292);
    pdf.text("Página " + (page + 1) + " de " + pages, 200, 292, { align: "right" });
    pdf.setTextColor(0);
  }
  return pdf;
}
