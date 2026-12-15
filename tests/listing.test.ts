import { test } from "node:test";
import assert from "node:assert/strict";
import { jsPDF } from "jspdf";
import { parseListingLines, readListingPdf } from "../src/lib/listing.ts";

// Renglones tomados del «Listado de artículos» real de Farmacia Jauregui.
const sample = [
  ["105234", "HONG-SAN CREMA VAG X 30 G", "4.575,66", "4,87", "16.060,57", "2", "7592074004853", "411"],
  ["103980", "AC PANTENE RESTAURACION 200 ML.", "6.408,55", "6,82", "22.494,01", "1", "7501006721294", "420002"],
  ["117888", "ACETILCISTEINA ZIFLUVIS 600 MG X 3 G", "610,71", "0,65", "2.143,59", "10", "", "2"],
  ["11", "ACETOBEN JBE X 120 ML RONAVA", "6.417,19", "6,83", "22.524,34", "1", "7592806121018", "210094"],
  ["120914", "ACIDO HIALURONICO 2% X 9 OVULOS", "12.787,41", "13,61", "44.883,81", "1", "7590081000028", ""],
  ["120640", "ADH MICROPORE 1\" C/PIEL", "2.190,68", "2,33", "7.689,29", "22", "", "408001"],
];

test("interpreta los renglones del listado y omite títulos y encabezados", () => {
  const lines = [
    "TORTOSA FARMACIA JAUREGUI", "LISTADO DE ARTICULOS AL: 14-12-2026 08:23:17",
    "C. Art Descripcion PMVP USD COP Exist. Cod. Barra Clase",
    ...sample.map((r) => r.filter(Boolean).join(" ")),
    "Página 1 de 55",
  ];
  const listing = parseListingLines(lines);
  assert.equal(listing.issuedAt, "14-12-2026 08:23:17");
  assert.deepEqual(listing.rows, sample);
  assert.deepEqual(listing.ignored, []);
});

test("lee el PDF con columnas alineadas a la derecha, varias páginas y sin código de barras", async () => {
  const pdf = new jsPDF();
  const columns = [{ x: 11 }, { x: 25 }, { x: 108, right: true }, { x: 122, right: true }, { x: 146, right: true }, { x: 156, right: true }, { x: 160 }, { x: 186 }];
  for (const [page, rows] of [sample.slice(0, 3), sample.slice(3)].entries()) {
    if (page) pdf.addPage();
    pdf.setFontSize(12); pdf.text("TORTOSA FARMACIA JAUREGUI", 60, 12);
    pdf.setFontSize(10); pdf.text("LISTADO DE ARTICULOS AL: 14-12-2026 08:23:17", 55, 18);
    pdf.setFontSize(7);
    ["C. Art", "Descripcion", "PMVP", "USD", "COP", "Exist.", "Cod. Barra", "Clase"].forEach((h, i) => pdf.text(h, columns[i].x - (columns[i].right ? 8 : 0), 26));
    rows.forEach((r, line) => r.forEach((value, i) => {
      if (value) pdf.text(value, columns[i].x, 32 + line * 5, columns[i].right ? { align: "right" } : undefined);
    }));
  }
  const listing = await readListingPdf(pdf.output("arraybuffer"));
  assert.deepEqual(listing.rows, sample);
  assert.equal(listing.issuedAt, "14-12-2026 08:23:17");
});

test("rechaza un PDF que no es el listado", async () => {
  const pdf = new jsPDF();
  pdf.text("Factura 123", 20, 20);
  await assert.rejects(readListingPdf(pdf.output("arraybuffer")), /No reconocimos artículos/);
});
