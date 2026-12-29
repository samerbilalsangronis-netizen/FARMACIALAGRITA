"use client";
import { useState, type FormEvent } from "react";
import { Coins } from "lucide-react";
import { amountPattern, decimal, displayDate, localDay } from "@/lib/domain";
import { rpc } from "@/lib/supabase";
import { accessError, type Operation } from "@/lib/use-operation";
import { Button } from "./ui/button";
import { Field, Notice } from "./ui/shared";

const number = (value: number, digits = 2) => new Intl.NumberFormat("es-VE", { minimumFractionDigits: digits, maximumFractionDigits: 6 }).format(value);
// Un cambio mayor que este porcentaje pide confirmación: evita guardar una tasa con un cero de más o de menos.
const bigChange = 15;

// Tasa del día: la registra la administración o cualquier cajera. Cada farmacia tiene la suya,
// y las demás cajas de esa farmacia la reciben al sincronizar.
export function DailyRate({ op, compact = false }: { op: Operation; compact?: boolean }) {
  const rate = op.catalog?.rate ?? op.local?.grant.catalog.rate ?? null;
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(!compact);
  const [review, setReview] = useState<{ ves: string; cop: string; warning: string } | null>(null);
  const today = Boolean(rate && localDay(rate.created_at) === localDay());
  const online = op.connection !== "offline" && !op.needsReconnect;

  function check(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(""); setSuccess("");
    const data = new FormData(event.currentTarget);
    const ves = String(data.get("ves") ?? "").trim().replace(",", ".");
    const cop = String(data.get("cop") ?? "").trim().replace(",", ".");
    if (![ves, cop].every((value) => amountPattern.test(value) && new decimal(value).gt(0))) {
      setError("Ingresa las dos tasas como números positivos, por ejemplo 250,50.");
      return;
    }
    const changes = rate ? [["bolívares", ves, rate.ves], ["pesos", cop, rate.cop]] as const : [];
    const jumps = changes.filter(([, next, current]) => new decimal(next).minus(current).abs().div(current).times(100).gt(bigChange));
    const warning = jumps.map(([label, next, current]) => `${label}: de ${number(current)} a ${number(Number(next))}`).join(" · ");
    if (warning) { setReview({ ves, cop, warning }); return; }
    void save(ves, cop);
  }

  async function save(ves: string, cop: string) {
    if (busy) return;
    setBusy(true); setError(""); setReview(null);
    try {
      await rpc("set_rate", { ves_per_usd: ves, cop_per_usd: cop, note: "" });
      await op.sync(true);
      setSuccess("Tasa guardada. Las demás cajas de esta farmacia la reciben al sincronizar (en menos de un minuto con internet).");
      if (compact) setEditing(false);
    } catch (e) { setError(accessError(e)); }
    finally { setBusy(false); }
  }

  return <section className={"card stack daily-rate" + (compact ? " daily-rate-compact" : "")} aria-label="Tasa del día">
    <div className="section-title"><div><h2>Tasa del día</h2>
      {rate ? <p><strong>1 USD = Bs. {number(rate.ves)} · COP {number(rate.cop, 0)}</strong><br />
        <small>{today ? "Registrada hoy" : "Última registrada"} · {displayDate(rate.created_at)}{rate.note ? " · " + rate.note : ""}</small></p>
        : <p>Aún no hay una tasa registrada.</p>}</div>
      <span className={"pill " + (today ? "green" : "warning")}><Coins size={14} aria-hidden /> {today ? "Al día" : "Por actualizar"}</span></div>
    {error && <Notice>{error}</Notice>}{success && <Notice success>{success}</Notice>}
    {!online && <Notice>Conéctate a internet para registrar la tasa.</Notice>}
    {compact && !editing ? <div><Button variant="outline" disabled={!online} onClick={() => { setEditing(true); setSuccess(""); }}>Actualizar tasa del día</Button></div> :
      <form className="stack" onSubmit={check} key={rate?.id ?? "sin-tasa"}>
        <div className="form-grid">
          <Field label="Bolívares por 1 USD"><input name="ves" inputMode="decimal" defaultValue={rate ? String(rate.ves).replace(".", ",") : ""} required /></Field>
          <Field label="Pesos por 1 USD"><input name="cop" inputMode="decimal" defaultValue={rate ? String(rate.cop).replace(".", ",") : ""} required /></Field>
        </div>
        {review ? <div className="shift-confirm" role="alert"><p>La tasa cambia más de {bigChange} % ({review.warning}). Revisa que no falte ni sobre un cero.</p>
          <div className="actions"><Button type="button" disabled={busy} onClick={() => void save(review.ves, review.cop)}>Sí, guardar esta tasa</Button>
            <Button type="button" variant="ghost" disabled={busy} onClick={() => setReview(null)}>Corregir</Button></div></div>
          : <div className="actions"><Button type="submit" disabled={busy || !online}>{busy ? "Guardando…" : "Guardar tasa del día"}</Button>
            {compact && <Button type="button" variant="ghost" disabled={busy} onClick={() => setEditing(false)}>Cancelar</Button>}</div>}
        <small className="muted">Aplica a todas las cajas de esta farmacia. Las ventas ya hechas conservan la tasa con la que se cobraron.</small>
      </form>}
  </section>;
}
