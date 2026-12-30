"use client";
import { useState, type FormEvent } from "react";
import { PackagePlus } from "lucide-react";
import { decimal, money } from "@/lib/domain";
import { rpc } from "@/lib/supabase";
import { accessError, type Operation } from "@/lib/use-operation";
import { Button } from "./ui/button";
import { Field, Notice } from "./ui/shared";

// Las cajeras pueden agregar productos nuevos cuando su farmacia lo permite (FarmaWorld).
export const canAddProducts = (op: Operation) => op.profile?.role !== "admin" && Boolean(op.catalog?.settings.cashier_products);

// Alta rápida: solo nombre y precio de venta en USD. No edita productos existentes.
export function QuickProduct({ op, initialName = "", onDone, onCancel }: { op: Operation; initialName?: string;
  onDone?: (product: { id: string; name: string; price: number }) => void; onCancel?: () => void }) {
  const [name, setName] = useState(initialName);
  const [price, setPrice] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const online = op.connection !== "offline" && !op.needsReconnect;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const clean = name.trim().replace(/\s+/g, " ");
    const value = price.trim().replace(",", ".");
    if (clean.length < 3) { setError("Escribe el nombre completo del producto."); return; }
    if (!/^\d{1,7}(?:\.\d{1,2})?$/.test(value) || !new decimal(value).gt(0)) { setError("Indica el precio de venta en USD, por ejemplo 2,50."); return; }
    setBusy(true); setError("");
    try {
      const product = await rpc<{ id: string; name: string; price: number }>("add_product", { product_name: clean, sale_price: value });
      await op.sync(true);
      onDone?.(product);
      setName(""); setPrice("");
    } catch (e) { setError(accessError(e)); }
    finally { setBusy(false); }
  }

  return <section className="card stack quick-product" aria-label="Agregar producto">
    <h2><PackagePlus size={19} aria-hidden /> Agregar producto al inventario</h2>
    <p className="muted">Solo nombre y precio de venta. Queda disponible en todas las cajas al sincronizar. Para corregir un producto ya creado, avisa a la administración.</p>
    {!online && <Notice>Conéctate a internet para agregar productos.</Notice>}
    {error && <Notice>{error}</Notice>}
    <form className="stack" onSubmit={submit}>
      <div className="form-grid">
        <Field label="Nombre del producto"><input value={name} onChange={(e) => setName(e.target.value)} maxLength={200} required placeholder="Ej.: ACETAMINOFEN 500MG X 10 TAB GENVEN" /></Field>
        <Field label="Precio de venta USD"><input inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} required placeholder="0,00" /></Field>
      </div>
      <div className="actions"><Button type="submit" disabled={busy || !online}>{busy ? "Guardando…" : "Agregar producto"}</Button>
        {onCancel && <Button type="button" variant="ghost" disabled={busy} onClick={onCancel}>Cancelar</Button>}</div>
    </form>
  </section>;
}

export const addedMessage = (product: { name: string; price: number }) => `Producto agregado: ${product.name} · ${money(String(product.price))}.`;
