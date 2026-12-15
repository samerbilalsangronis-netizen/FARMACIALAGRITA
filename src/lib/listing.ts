// Lector del "Listado de artículos" que exporta en PDF el sistema principal de Farmacia Jauregui:
// C. Art · Descripción · PMVP (Bs.) · USD · COP · Exist. · Cod. Barra · Clase.
// Convierte cada renglón del PDF en una fila con los mismos encabezados que tendría un Excel,
// para que la importación use el mismo asistente y las mismas validaciones.

export const listingHeaders = ["C. Art", "Descripcion", "PMVP", "USD", "COP", "Exist.", "Cod. Barra", "Clase"];

const money = String.raw`-?\d{1,3}(?:\.\d{3})*,\d{2}`;
const row = new RegExp(String.raw`^(\d{1,12})\s+(.+?)\s+(${money})\s+(${money})\s+(${money})\s+(-?\d{1,3}(?:\.\d{3})*|-?\d+)(?:\s+(\S+))?(?:\s+(\S+))?$`);

export type Listing = { headers: string[]; rows: string[][]; issuedAt: string | null; ignored: string[] };

/** Interpreta las líneas de texto del listado. Las líneas de títulos, encabezados y pies se omiten. */
export function parseListingLines(lines: string[]): Listing {
  const rows: string[][] = [];
  const ignored: string[] = [];
  let issuedAt: string | null = null;
  for (const raw of lines) {
    const line = raw.replace(/\s+/g, " ").trim();
    if (!line) continue;
    const date = /AL:?\s*(\d{2}[-/]\d{2}[-/]\d{4}(?:\s+\d{1,2}:\d{2}(?::\d{2})?)?)/i.exec(line);
    if (date && !issuedAt) issuedAt = date[1];
    const match = row.exec(line);
    if (!match) {
      // Un renglón que empieza con un código y tiene importes pero no encaja se informa para revisarlo.
      if (/^\d{1,12}\s+\S/.test(line) && /\d,\d{2}/.test(line)) ignored.push(line);
      continue;
    }
    const [, code, name, bs, usd, cop, stock, first, second] = match;
    let barcode = "";
    let category = "";
    if (second !== undefined) { barcode = first; category = second; }
    else if (first !== undefined) {
      // Con un solo dato al final: los códigos de barras tienen 7 o más dígitos; las clases, menos.
      if (/^\d{7,}$/.test(first)) barcode = first; else category = first;
    }
    rows.push([code, name.trim(), bs, usd, cop, stock, barcode, category]);
  }
  return { headers: listingHeaders, rows, issuedAt, ignored };
}

type TextItem = { str: string; x: number; y: number; width: number };

/** Agrupa los fragmentos de texto de una página en líneas, de arriba hacia abajo y de izquierda a derecha. */
export function linesFromItems(items: TextItem[]): string[] {
  const sorted = items.filter((item) => item.str.trim()).sort((a, b) => b.y - a.y || a.x - b.x);
  const groups: TextItem[][] = [];
  for (const item of sorted) {
    const group = groups.at(-1);
    if (group && Math.abs(group[0].y - item.y) <= 2.5) group.push(item); else groups.push([item]);
  }
  return groups.map((group) => {
    group.sort((a, b) => a.x - b.x);
    let text = "";
    let end = -Infinity;
    for (const item of group) {
      if (text && item.x - end > 0.8) text += " ";
      text += item.str;
      end = item.x + item.width;
    }
    return text;
  });
}

/** Extrae el texto del PDF (en el navegador o en Node) y lo interpreta como listado de artículos. */
export async function readListingPdf(bytes: ArrayBuffer): Promise<Listing> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const scope = globalThis as typeof globalThis & { pdfjsWorker?: unknown };
  // El lector corre en la misma página: no hace falta servir un archivo de worker aparte.
  if (!scope.pdfjsWorker) scope.pdfjsWorker = await import("pdfjs-dist/legacy/build/pdf.worker.mjs");
  const task = pdfjs.getDocument({ data: new Uint8Array(bytes.slice(0)), useSystemFonts: false });
  const pdf = await task.promise;
  try {
    const lines: string[] = [];
    for (let page = 1; page <= pdf.numPages; page++) {
      const content = await (await pdf.getPage(page)).getTextContent();
      const items: TextItem[] = [];
      for (const item of content.items) {
        if (!("str" in item)) continue;
        items.push({ str: item.str, x: item.transform[4], y: item.transform[5], width: item.width });
      }
      lines.push(...linesFromItems(items));
    }
    const listing = parseListingLines(lines);
    if (!listing.rows.length) {
      throw new Error("No reconocimos artículos en este PDF. Usa el «Listado de artículos» del sistema principal, o exporta el inventario a Excel.");
    }
    return listing;
  } finally {
    await task.destroy();
  }
}
