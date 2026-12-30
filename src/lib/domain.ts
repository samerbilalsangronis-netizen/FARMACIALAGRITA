import Decimal from "decimal.js";
import { z } from "zod";

export type Currency = "USD" | "VES" | "COP";
export type Profile = { id: string; username: string; role: "admin" | "cashier" };
export type Product = {
  id: string; code: string; barcode: string | null; name: string; ingredient: string; strength: string;
  presentation: string; category: string; laboratory: string; price: number | null; price_id: string | null;
  net_cost?: number | null; markup_percent?: number | null;
  stock: number; min_stock: number; batch: string | null; expiration: string | null; active: boolean; updated_at: string;
};
export type Settings = {
  stock_tracking?: boolean; markup_percent?: number; cashier_products?: boolean;
  pharmacy_name: string; address: string; phone: string; offline_hours: number;
  rate_hours: number; stale_policy: "confirm" | "block";
};
export type Rate = { id: string; ves: number; cop: number; created_at: string; note?: string };
export type Method = { code: string; label: string; currencies?: Currency[] };
export const registerLabel = (register: number) => register === 4 ? "Administración" : "Caja " + register;
export type Catalog = { sync_controls_enabled?: boolean; payment_rules_enabled?: boolean; admin_shifts_enabled?: boolean; simple_pricing_enabled?: boolean; pricing_enabled?: boolean; products: Product[]; settings: Settings; rate: Rate | null; methods: Method[] };
export type Grant = { shift_id?: string | null; shift_required?: boolean; id: string; cashier_id: string; issued_at: string; expires_at: string; rate_hours: number; stale_policy: "confirm" | "block"; catalog: Catalog };
export type Customer = { id: string; name: string; document: string; phone?: string | null; notes?: string | null };
export type Payment = { currency: Currency; method: string; amount: string; change_amount: string };
export type SalePayload = {
  id: string; grant_id: string; rate_id: string | null; customer_id: string | null; occurred_at: string;
  stale_confirmed: boolean; discount: string; items: { product_id: string; price_id: string; quantity: number }[]; payments: Payment[];
};
export type Receipt = {
  id: string; occurred_at: string; cashier_name: string; cashier_id?: string; device_label?: string; cancellation_reason?: string; remote_pending?: boolean; customer_id?: string | null; customer_name: string | null; total: number | string;
  customer_document?: string | null;
  discount?: number | string;
  sale_items: { product_id: string; name: string; quantity: number; unit_price: number | string }[];
  sale_payments: { currency: Currency; method: string; amount: number | string; change_amount: number | string; usd: number | string; rate: number | string }[];
  fiscal_status: "pending" | "review" | "transferred" | "void";
  reconciliation: boolean; fiscal_transfers?: { invoice: string; fiscal_date: string; note: string } | null;
  local?: "pending" | "error"; error?: string;
};
export type QueuedSale = { payload: SalePayload; receipt: Receipt };
// Factura en espera: borrador local que todavía no es una venta ni se envía al servidor.
export type HeldSale = {
  id: string; created_at: string; paused_at: string;
  cart: Record<string, number>; discount: string; payments: Payment[]; customer: Customer | null;
  total: string; lines: number;
};
export const heldSalesLimit = 20;
export const decimal = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });
export const currencies = ["USD", "VES", "COP"] as const;
export const currencyScale = (currency: Currency) => currency === "COP" ? 0 : 2;
export const amountPattern = /^\d{1,14}(?:\.\d{1,6})?$/;
export const money = (amount: number | string, currency: Currency = "USD") =>
  new Intl.NumberFormat("es-VE", { style: "currency", currency, currencyDisplay: "code", maximumFractionDigits: currencyScale(currency), minimumFractionDigits: currencyScale(currency) }).format(Number(amount));
export const displayDate = (value: string) => new Intl.DateTimeFormat("es-VE", { dateStyle: "short", timeStyle: "short", timeZone: "America/Caracas" }).format(new Date(value));
export const localDay = (value: string | number | Date = new Date()) => new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Caracas", year: "numeric", month: "2-digit", day: "2-digit",
}).format(new Date(value));

function exchangeRate(currency: Currency, rate: Rate | null) {
  return currency === "USD" ? 1 : currency === "VES" ? rate?.ves : rate?.cop;
}

export function amountInCurrency(usd: string, currency: Currency, rate: Rate | null) {
  const exchange = exchangeRate(currency, rate);
  return exchange ? new decimal(usd).times(exchange).toFixed(currencyScale(currency)) : null;
}

export function paymentValue(payment: Payment, rate: Rate | null) {
  const exchange = exchangeRate(payment.currency, rate);
  if (!exchange || !amountPattern.test(payment.amount) || !amountPattern.test(payment.change_amount)) throw new Error("Completa los importes y verifica la tasa.");
  const amount = new decimal(payment.amount);
  const change = new decimal(payment.change_amount);
  const places = currencyScale(payment.currency);
  if (!amount.gt(change) || amount.decimalPlaces() > places || change.decimalPlaces() > places) {
    throw new Error("Verifica los decimales y el cambio de cada pago.");
  }
  const usd = amount.minus(change).div(exchange).toDecimalPlaces(2);
  if (usd.lte(0)) throw new Error("Cada pago debe equivaler al menos a USD 0,01.");
  return { ...payment, rate: exchange, usd: usd.toFixed(2) };
}

export const productSchema = z.object({
  code: z.string().trim().min(1).max(60).transform((code) => code.toUpperCase()),
  name: z.string().trim().min(1).max(200),
  barcode: z.string().trim().max(100).optional(),
  ingredient: z.string().max(200).optional(),
  strength: z.string().max(120).optional(),
  presentation: z.string().max(120).optional(),
  category: z.string().max(120).optional(),
  laboratory: z.string().max(120).optional(),
  price: z.string().regex(/^\d{1,12}(?:\.\d{1,2})?$/).refine((price) => new decimal(price).gt(0)),
  stock: z.string().regex(/^\d{1,9}$/).optional(),
  min_stock: z.string().regex(/^\d{1,9}$/).optional(),
  batch: z.string().max(120).optional(),
  expiration: z.union([z.literal(""), z.iso.date()]).optional(),
  active: z.boolean().optional(),
});

export const productFields = [
  ["code", "Código interno"], ["barcode", "Código de barras"], ["name", "Nombre"],
  ["ingredient", "Principio activo"], ["strength", "Concentración"], ["presentation", "Presentación"],
  ["category", "Categoría"], ["laboratory", "Laboratorio"], ["price", "Precio USD"], ["stock", "Existencias"],
  ["min_stock", "Stock mínimo"], ["batch", "Lote"], ["expiration", "Vencimiento"],
] as const;
export type ProductField = typeof productFields[number][0];
export const normalize = (text: string) => text.toLowerCase().normalize("NFD").replace(/\p{Diacritic}/gu, "");
export const disclaimer = "COMPROBANTE INTERNO DE CONTROL — NO ES FACTURA FISCAL";


export function salePriceFromCost(netCost: string, markup: string): string {
  const costText = netCost.trim().replace(",", ".");
  const percentText = markup.trim().replace(",", ".");
  if (!/^\d{1,10}(?:\.\d{1,4})?$/.test(costText) || !/^\d{1,5}(?:\.\d{1,4})?$/.test(percentText)) {
    throw new Error("Indica un costo neto y un porcentaje válidos, con hasta cuatro decimales.");
  }
  const cost = new decimal(costText); const percent = new decimal(percentText);
  if (cost.lte(0) || percent.gt(10000)) throw new Error("El costo debe ser mayor que cero y el porcentaje entre 0 y 10000.");
  const price = cost.times(percent.div(100).plus(1)).toDecimalPlaces(2);
  if (price.lte(0) || price.gt("999999999999.99")) throw new Error("El precio calculado está fuera de rango.");
  return price.toFixed(2);
}


const methodCurrencies: Record<string, readonly Currency[]> = {
  cash: ["USD", "COP"], zelle: ["USD"], mobile: ["VES"], transfer: ["VES"], card: ["VES"], transfer_co: ["COP"],
};
export function methodsForCurrency(methods: Method[], currency: Currency) {
  return methods.filter((m) => (methodCurrencies[m.code] ?? []).includes(currency) && (!m.currencies || m.currencies.includes(currency)));
}

// Asigna cada pago al saldo restante, respetando los decimales de su moneda.
export function paymentsWithEstimatedChange(payments: Payment[], totalUsd: string, rate: Rate | null): Payment[] {
  let remaining = new decimal(totalUsd);
  return payments.map((payment) => {
    let change = "0";
    try {
      paymentValue({ ...payment, change_amount: "0" }, rate);
      const due = amountInCurrency(decimal.max(remaining, 0).toFixed(2), payment.currency, rate);
      if (due !== null) change = decimal.max(new decimal(payment.amount).minus(due), 0).toFixed(currencyScale(payment.currency));
      const settled = { ...payment, change_amount: change };
      remaining = remaining.minus(paymentValue(settled, rate).usd);
      return settled;
    } catch { return { ...payment, change_amount: change }; }
  });
}

export type CollectionSummary = { payments: { currency: Currency; net: number | string }[] };
export function collectionTotals(summaries: CollectionSummary[]): Record<Currency, string> {
  const totals = { USD: new decimal(0), VES: new decimal(0), COP: new decimal(0) };
  // Las cajeras reciben resúmenes sin cobros: no hay nada que sumar.
  for (const summary of summaries) for (const payment of summary?.payments ?? []) totals[payment.currency] = totals[payment.currency].plus(payment.net);
  return { USD: totals.USD.toFixed(2), VES: totals.VES.toFixed(2), COP: totals.COP.toFixed(0) };
}
