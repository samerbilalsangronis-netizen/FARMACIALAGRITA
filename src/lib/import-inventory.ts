import { normalize, productFields, productSchema, type Product, type ProductField } from "./domain";

const importProductSchema = productSchema.extend({ price: productSchema.shape.price.optional() });

type Mapping = Partial<Record<ProductField, number>>;
const aliases: Partial<Record<ProductField, string[]>> = {
  code: ["codigo", "codigo interno", "sku", "referencia", "cod", "code", "c art", "cod art", "cod int", "codigo int", "cod interno", "codigo articulo", "articulo codigo"],
  barcode: ["codigo de barras", "codigo de barra", "cod barra", "cod barras", "ean", "barcode"],
  name: ["nombre", "descripcion", "producto", "articulo", "name"], ingredient: ["principio activo", "ingrediente"],
  strength: ["concentracion"], presentation: ["presentacion", "formato"], category: ["categoria", "grupo", "clase"],
  laboratory: ["laboratorio", "marca"], price: ["precio usd", "precio", "pvp", "precio de venta", "price", "usd", "precio dolares", "precio $"],
  stock: ["stock", "existencias", "existencia", "exist", "cantidad", "inventario"], min_stock: ["minimo", "stock minimo"],
  batch: ["lote"], expiration: ["vencimiento", "fecha de vencimiento", "caducidad"],
};
export function initialMapping(headers: string[]) {
  const result: Mapping = {};
  for (const [field] of productFields) {
    const index = headers.findIndex((name) => aliases[field]?.includes(headerKey(name)));
    if (index >= 0) result[field] = index;
  }
  return result;
}

const headerKey = (name: string) => normalize(name.trim().replace(/[_.\-:]/g, " ")).replace(/\s+/g, " ").trim();

export const importRowsLimit = 5000;
export type InventorySource = { headers: string[]; rows: string[][]; issuedAt?: string | null; ignored?: string[] };

export async function readInventory(file: File): Promise<InventorySource> {
  const extension = file.name.split(".").at(-1)?.toLowerCase();
  if (file.size > (extension === "pdf" ? 15_000_000 : 5_000_000)) throw new Error("El archivo es demasiado grande (máximo 15 MB en PDF y 5 MB en Excel o CSV).");
  const bytes = await file.arrayBuffer();
  let matrix: string[][];
  if (extension === "pdf") {
    const { readListingPdf } = await import("./listing");
    const listing = await readListingPdf(bytes);
    if (listing.rows.length > importRowsLimit) throw new Error("El listado tiene más de " + importRowsLimit + " artículos.");
    return listing;
  } else if (extension === "csv") {
    const { default: Papa } = await import("papaparse");
    let csv: string;
    try { csv = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
    catch { csv = new TextDecoder("windows-1252").decode(bytes); }
    const parsed = Papa.parse<string[]>(csv, { skipEmptyLines: "greedy" });
    if (parsed.errors.some((error) => error.type === "Quotes")) throw new Error("Revisa las comillas y separadores del CSV.");
    matrix = parsed.data;
  } else if (extension === "xlsx" || extension === "xls") {
    const XLSX = await import("xlsx");
    const book = XLSX.read(bytes, { sheetRows: importRowsLimit + 2, sheets: 0, cellText: true });
    if (!book.SheetNames[0]) throw new Error("No encontramos una hoja de inventario.");
    matrix = XLSX.utils.sheet_to_json<string[]>(book.Sheets[book.SheetNames[0]], {
      header: 1, raw: false, defval: "", blankrows: false, dateNF: "yyyy-mm-dd",
    });
  } else {
    throw new Error("Selecciona un archivo PDF (listado de artículos), CSV, XLS o XLSX.");
  }
  // Algunos sistemas ponen títulos antes de la tabla: se usa como encabezado la primera fila que tenga un código.
  const start = matrix.findIndex((row) => row.some((cell) => aliases.code?.includes(headerKey(String(cell)))));
  const [headers, ...rows] = start > 0 ? matrix.slice(start) : matrix;
  if (!headers || !rows.length || rows.length > importRowsLimit || headers.length > 100) {
    throw new Error("Usa una fila de encabezados y entre 1 y " + importRowsLimit + " filas de hasta 100 columnas.");
  }
  return { headers, rows };
}

/** Convierte "4.575,66", "4,87", "1,234.50" o "12" en un número con punto decimal. */
export function decimalText(value: string) {
  const text = value.replace(/[\s$]|Bs\.?|USD/gi, "");
  const last = Math.max(text.lastIndexOf(","), text.lastIndexOf("."));
  if (last < 0) return text;
  const decimals = text.length - last - 1;
  // Un único separador seguido de exactamente tres cifras es de miles (1.250 o 1,250).
  if (decimals === 3 && (text.match(/[.,]/g) ?? []).length === 1) return text.replace(/[.,]/g, "");
  return text.slice(0, last).replace(/[.,]/g, "") + "." + text.slice(last + 1);
}

function normalizedValue(field: ProductField, value: string) {
  if (field === "price") return value ? decimalText(value) : value;
  if (field === "stock" || field === "min_stock") {
    if (!value) return value;
    const amount = Number(decimalText(value));
    // Existencias negativas o con decimales del sistema principal se redondean hacia abajo y nunca bajan de cero.
    return Number.isFinite(amount) ? String(Math.max(0, Math.floor(amount))) : value;
  }
  // El programa principal deja espacios al inicio y dobles en los nombres y códigos de barra.
  return value.replace(/\s+/g, " ").trim();
}

export function reviewInventory(rows: string[][], mapping: Mapping, selected: Set<ProductField>, products: Product[], syncStock = false) {
  const byCode = new Map(products.map((p) => [p.code, p]));
  const byBarcode = new Map(products.filter((p) => p.barcode).map((p) => [p.barcode, p]));
  const codeCount = new Map<string, number>();
  const barcodeCount = new Map<string, number>();
  const raw = rows.map((row) => {
    const values: Partial<Record<ProductField, string>> = {};
    for (const [field] of productFields) {
      const index = mapping[field];
      if (index !== undefined) values[field] = normalizedValue(field, String(row[index] ?? "").trim());
    }
    if (values.price === "") delete values.price;
    const code = values.code?.toUpperCase();
    if (code) codeCount.set(code, (codeCount.get(code) ?? 0) + 1);
    if (values.barcode) barcodeCount.set(values.barcode, (barcodeCount.get(values.barcode) ?? 0) + 1);
    return { ...values, code };
  });
  return raw.map((values, i) => {
    const existing = values.code ? byCode.get(values.code) : undefined;
    const claimed = values.barcode ? byBarcode.get(values.barcode) : undefined;
    const repeated = Boolean(values.code && (codeCount.get(values.code) ?? 0) > 1);
    // Un código de barras repetido en el archivo o de otro producto no impide importar el artículo:
    // entra sin ese código de barras y se avisa en la revisión.
    const droppedBarcode = values.barcode && ((barcodeCount.get(values.barcode) ?? 0) > 1 || (claimed && claimed.id !== existing?.id)) ? values.barcode : null;
    if (droppedBarcode) delete values.barcode;
    const changes = productFields.flatMap(([field, label]) => {
      const incoming = values[field];
      if (field === "price" && existing?.net_cost != null) return [];
      if (field === "code" || field === "stock" || incoming === undefined || !selected.has(field) || !existing) return [];
      const before = String(existing[field] ?? "");
      // 0.6 y 0.60 son el mismo precio: no se reenvía como cambio en cada importación diaria.
      const same = before === incoming || ((field === "price" || field === "min_stock") && before !== "" && incoming !== "" && Number(before) === Number(incoming));
      return same ? [] : [{ field, label, before, after: incoming }];
    });
    const stockValid = values.stock !== undefined && /^\d{1,9}$/.test(values.stock);
    const stockChange = existing && stockValid && String(existing.stock) !== values.stock ? { before: existing.stock, after: Number(values.stock) } : null;
    const heldStock = !syncStock && stockChange ? values.stock! : null;
    const data = existing ? { code: existing.code, name: existing.name, price: existing.price === null ? undefined : String(existing.price),
      ...Object.fromEntries(changes.map(({ field, after }) => [field, after])) } : values;
    const checked = importProductSchema.safeParse(data);
    const status = repeated ? "duplicate" : !checked.success ? "error" : !existing ? "new" : changes.length ? "update" : "skip";
    const problems = checked.success ? "" : checked.error.issues.map(({ path }) => productFields.find(([field]) => field === path[0])?.[1] ?? String(path[0])).join(", ");
    // En la importación diaria, la existencia del archivo se aplica aunque el resto del producto no cambie.
    const stock = syncStock && existing && stockValid && !repeated ? { code: existing.code, stock: values.stock! } : null;
    return { index: i + 2, name: values.name ?? existing?.name ?? "", code: values.code ?? "", status, changes, heldStock, stockChange: syncStock ? stockChange : null, stock,
      droppedBarcode, problems, data: checked.success ? checked.data : null, expected: existing?.updated_at ?? null };
  });
}

/**
 * El listado del programa principal solo trae artículos con existencia. En la importación diaria,
 * los productos del catálogo que tienen existencia y no aparecen en el archivo quedan en cero.
 */
export function absentStock(products: Product[], review: { code: string }[]) {
  const listed = new Set(review.map((r) => r.code).filter(Boolean));
  return products.filter((p) => p.stock > 0 && !listed.has(p.code.toUpperCase()))
    .map((p) => ({ code: p.code, name: p.name, before: p.stock, stock: "0" }));
}
