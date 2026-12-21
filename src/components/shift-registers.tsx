"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { Download, RefreshCw } from "lucide-react";
import { currentBrand, pharmacyDisplayName } from "@/lib/brand";
import { collectionTotals, displayDate, registerLabel, localDay, money } from "@/lib/domain";
import { rpc } from "@/lib/supabase";
import { accessError, type Operation } from "@/lib/use-operation";
import { CollectionTotals } from "./collection-totals";
import { DailyRegisters, ProductUnits, type Summary } from "./registers";
import { Button } from "./ui/button";
import { Empty, Field, Heading, Notice } from "./ui/shared";

type Shift = { pending_count?: number; pending_devices?: string | null; id: string; cashier_id?: string; register_no: number; cashier_name: string; business_day: string; started_at: string; ended_at: string | null;
  summary: Summary; closure: { revision: number; closed_at: string; summary: Summary } | null; changed: boolean };
const count = new Intl.NumberFormat("es-VE");

export function Registers({ op, dashboard = false }: { op: Operation; dashboard?: boolean }) {
  const [supported, setSupported] = useState<boolean | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    if (dashboard || op.connection === "offline" || supported !== null) return;
    let live = true;
    void rpc("register_shift_day", { report_day: localDay() }).then((value) => { if (live) setSupported(Array.isArray(value)); }).catch((e) => {
      if (!live) return;
      const message = accessError(e);
      if (/could not find.*function|function.*does not exist|schema cache.*register_shift_day/i.test(message)) setSupported(false);
      else setError(message);
    });
    return () => { live = false; };
  }, [dashboard, op.connection, supported]);
  if (dashboard || supported === false) return <DailyRegisters op={op} dashboard={dashboard} />;
  if (supported === null) return <section className="card stack"><h2>Cierres por turno</h2><p>{op.connection === "offline" ? "Conéctate para consultar o cerrar los turnos. Las ventas del turno preparado pueden continuar sin conexión." : "Comprobando los turnos de caja…"}</p>{error && <Notice>{error}</Notice>}<Button variant="outline" onClick={() => { setError(""); setSupported(null); void rpc("register_shift_day", { report_day: localDay() }).then(() => setSupported(true)).catch((e) => setError(accessError(e))); }}>Reintentar</Button></section>;
  return <ShiftRegisters op={op} />;
}

type Period = "today" | "yesterday" | "week" | "day";
const periods: { id: Period; label: string }[] = [{ id: "today", label: "Hoy" }, { id: "yesterday", label: "Ayer" }, { id: "week", label: "Últimos 7 días" }, { id: "day", label: "Otra fecha" }];
const shiftDay = (day: string, back: number) => localDay(Date.parse(day + "T12:00:00-04:00") - back * 86_400_000);
const longDay = (day: string) => {
  const text = new Intl.DateTimeFormat("es-VE", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "America/Caracas" }).format(new Date(day + "T12:00:00-04:00"));
  return text.charAt(0).toUpperCase() + text.slice(1);
};
const hour = (value: string) => new Intl.DateTimeFormat("es-VE", { hour: "numeric", minute: "2-digit", timeZone: "America/Caracas" }).format(new Date(value));
function duration(from: string, to: string | null, now: number) {
  const minutes = Math.max(0, Math.round(((to ? Date.parse(to) : now) - Date.parse(from)) / 60_000));
  return minutes < 60 ? minutes + " min" : Math.floor(minutes / 60) + " h " + String(minutes % 60).padStart(2, "0") + " min";
}
function periodText(entries: Shift[]) {
  const days = [...new Set(entries.map((s) => s.business_day))].sort();
  return days.length > 1 ? "Fechas de apertura del " + days[0] + " al " + days.at(-1) : "Fecha de apertura " + days[0];
}

function ShiftRegisters({ op }: { op: Operation }) {
  const admin = op.profile?.role === "admin";
  const [today, setToday] = useState(localDay);
  // Administración abre en los últimos 7 días: un turno de ayer sigue a la vista aunque hoy se abra otro en la misma caja.
  const [period, setPeriod] = useState<Period>(admin ? "week" : "today");
  const [picked, setPicked] = useState(localDay);
  const [register, setRegister] = useState<number | "all">("all");
  const [data, setData] = useState<{ key: string; shifts: Shift[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [confirm, setConfirm] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [legacy, setLegacy] = useState(false);
  const [now, setNow] = useState(Date.now);
  const openingId = useRef(crypto.randomUUID());
  const mutation = useRef(false);
  const sequence = useRef(0);
  const connected = !op.needsReconnect && op.connection !== "offline";
  const pending = Boolean(op.local?.sales.some((s) => s.receipt.local));
  const days = period === "today" ? [today] : period === "yesterday" ? [shiftDay(today, 1)] : period === "week" ? Array.from({ length: 7 }, (_, i) => shiftDay(today, i)) : [picked];
  const key = days.join(",");
  const all = data?.key === key ? data.shifts : [];
  const inRange = all.filter((s) => days.includes(s.business_day) || !s.ended_at);
  const registers = [...new Set([1, 2, 3, ...all.map((s) => s.register_no)])].sort((a, b) => a - b);
  const shifts = inRange.filter((s) => register === "all" || s.register_no === register);
  const active = shifts.filter((s) => !s.ended_at);
  const ownShift = (s: Shift) => s.cashier_id === op.profile?.id || (!admin && s.cashier_id === undefined);
  const ownActive = all.filter((s) => !s.ended_at && ownShift(s));
  const history = shifts.filter((s) => s.ended_at && days.includes(s.business_day));
  const historyDays = [...new Set(history.map((s) => s.business_day))].sort().reverse();
  const summaries = shifts.map((s) => s.closure?.summary ?? s.summary);
  const sales = summaries.reduce((n, s) => n + s.sales, 0);
  const load = useCallback(async () => {
    const request = ++sequence.current;
    const range = key.split(",");
    setLoading(true);
    try {
      // Un turno abierto llega en cada fecha consultada: se deja una sola vez.
      const lists = await Promise.all(range.map((report_day) => rpc<Shift[]>("register_shift_day", { report_day })));
      const unique = new Map<string, Shift>();
      for (const row of lists.flat()) unique.set(row.id, row);
      if (request === sequence.current) { setData({ key, shifts: [...unique.values()] }); setError(""); }
    } catch (e) { if (request === sequence.current) setError(accessError(e)); }
    finally { if (request === sequence.current) setLoading(false); }
  }, [key]);
  useEffect(() => {
    if (!connected) return;
    void load();
    const timer = window.setInterval(() => { setToday(localDay()); setNow(Date.now()); void load(); }, 45_000);
    return () => { sequence.current++; clearInterval(timer); };
  }, [connected, load]);

  async function change(shift?: string) {
    if (mutation.current || pending || op.connection !== "online" || (shift && all.find(s=>s.id===shift)?.pending_count)) return;
    mutation.current = true; setBusy(true); setError(""); setNotice("");
    try {
      if (shift) { await rpc("close_register_shift", { shift }); await op.invalidateShift(shift); setNotice(admin ? "Cierre del turno guardado. Ya puedes descargar su PDF." : "Cierre del turno guardado. Administración recibe el reporte con los importes."); }
      else { await rpc("open_register_shift", { request_id: openingId.current }); openingId.current = crypto.randomUUID(); setToday(localDay()); setNotice("Turno iniciado. Prepara o actualiza el dispositivo para continuar con las ventas."); }
      setConfirm(null);
      await op.sync(true);
      await load();
    } catch (e) { setError(accessError(e)); }
    finally { mutation.current = false; setBusy(false); }
  }

  async function download(entries: Shift[], individual = false) {
    if (busy || !entries.length) return; setBusy(true); setError("");
    try {
      const [{ createReportPdf }, image] = await Promise.all([import("@/lib/report-pdf"), fetch(currentBrand().logo)]);
      if (!image.ok) throw new Error("No se pudo cargar el logo.");
      const summaries = entries.map((s) => s.closure!.summary);
      const collected = collectionTotals(summaries);
      const settings = op.catalog?.settings;
      const first = entries[0];
      const report = createReportPdf({
        title: individual ? "Cierre de turno · " + registerLabel(first.register_no) : "Cierres de turnos consolidados",
        pharmacy: pharmacyDisplayName(settings?.pharmacy_name), logo: new Uint8Array(await image.arrayBuffer()), rif: currentBrand().rif,
        address: settings?.address, phone: settings?.phone, period: periodText(entries), issuedAt: displayDate(new Date().toISOString()),
        register: { label: individual ? "CIERRE INDIVIDUAL" : "REPORTE DE ADMINISTRACIÓN", facts: individual ? [
          { label: "RESPONSABLE", value: first.cashier_name }, { label: "INICIO", value: displayDate(first.started_at) }, { label: "FIN", value: displayDate(first.ended_at!) },
        ] : [{ label: "TURNOS CERRADOS", value: String(entries.length) }, { label: "CAJAS INCLUIDAS", value: String(new Set(entries.map((s) => s.register_no)).size) + " de 4" }, { label: "VENTAS", value: count.format(summaries.reduce((n,s) => n+s.sales,0)) }] },
        coverage: "Cada turno se incluye una sola vez y pertenece a su fecha de apertura, aunque termine al día siguiente. Los importes por moneda son cobros reales netos de cambio, sin conversiones. Los productos se expresan en USD de referencia antes de descuentos. " +
          (entries.some((s) => s.changed) ? "Hay movimientos posteriores pendientes de incorporar en alguno de los cierres. " : "") +
          (!individual && active.length ? "Hay turnos abiertos excluidos de este consolidado." : ""),
        summaryTitle: "Cobros reales por moneda · Turnos cerrados incluidos",
        indicators: [{ label: "VENTAS EN DÓLARES", value: money(collected.USD,"USD") }, { label: "VENTAS EN BS.", value: money(collected.VES,"VES") }, { label: "VENTAS EN PESOS", value: money(collected.COP,"COP") }],
        sections: entries.flatMap((s) => {
          const summary = s.closure!.summary;
          const net = collectionTotals([summary]);
          const prefix = registerLabel(s.register_no) + " · " + displayDate(s.started_at);
          return [{ title: prefix + " · Cobros reales por moneda", columns: [{ label: "Dólares USD", width: 59 }, { label: "Bolívares VES", width: 59 }, { label: "Pesos COP", width: 60 }], rows: [[money(net.USD,"USD"),money(net.VES,"VES"),money(net.COP,"COP")]] }, { title: prefix, columns: [{ label: "Responsable / fin / versión", width: 70 }, { label: "Ventas / unidades", width: 40 }, { label: "Referencia USD", width: 36 }, { label: "Descuento", width: 32 }],
            rows: [[s.cashier_name + " / " + displayDate(s.ended_at!) + " / v" + s.closure!.revision, summary.sales + " / " + summary.units, money(summary.usd), money(summary.discounts)]] },
            { title: "Productos del turno", columns: [{ label: "Producto", width: 96 }, { label: "Unidades", width: 28 }, { label: "Subtotal USD", width: 54 }], rows: summary.products.map((p) => [p.name, count.format(p.units), money(p.subtotal)]) },
            { title: "Cobros netos del turno", columns: [{ label: "Método", width: 78 }, { label: "Moneda", width: 32 }, { label: "Importe", width: 68 }], rows: summary.payments.map((p) => [op.catalog?.methods.find((m) => m.code === p.method)?.label ?? p.method, p.currency, money(p.net,p.currency)]) }];
        }),
      });
      const days = [...new Set(entries.map((s) => s.business_day))].sort();
      report.save("cierre-turnos-" + days[0] + (days.length > 1 ? "-al-" + days.at(-1) : "") + (individual ? "-caja-" + first.register_no + "-" + first.id.slice(0,8) : "-consolidado") + ".pdf");
    } catch (e) { setError(accessError(e)); } finally { setBusy(false); }
  }
  const actions = (s: Shift) => <>
    {admin && s.closure && <Button variant="outline" disabled={busy} onClick={() => void download([s],true)}><Download size={17} /> PDF del turno</Button>}
    {ownShift(s) && (!s.ended_at || s.changed) && <Button disabled={busy || pending || Boolean(s.pending_count) || op.connection !== "online"} onClick={() => setConfirm(s.id)}>{s.ended_at ? "Actualizar cierre" : "Cerrar turno"}</Button>}
  </>;
  const warnings = (s: Shift) => <>
    {Boolean(s.pending_count) && <Notice>{s.pending_count} operaciones pendientes comunicadas por {s.pending_devices || "otro equipo"}. Revisa Historial de ventas; deben sincronizarse o anularse antes del cierre.</Notice>}
    {s.changed && <Notice>Se sincronizaron ventas o anulaciones después del cierre. Su responsable puede actualizarlo sin duplicar el turno.</Notice>}
    {confirm === s.id && <div className="shift-confirm"><p>¿Confirmar {s.ended_at ? "la actualización de este cierre" : "el cierre de este turno"}? Incluye {s.summary.sales} ventas sincronizadas. Luego podrás iniciar otro turno.</p><div className="actions"><Button disabled={busy || pending || Boolean(s.pending_count) || op.connection !== "online"} onClick={() => void change(s.id)}>Confirmar cierre</Button><Button variant="ghost" disabled={busy} onClick={() => setConfirm(null)}>Cancelar</Button></div></div>}
  </>;
  const status = (s: Shift) => <span className={"pill " + (s.changed ? "warning" : s.ended_at ? "green" : "live")}>{s.ended_at ? s.changed ? "Cierre por actualizar" : "Turno cerrado" : "Turno abierto"}</span>;

  function openCard(s: Shift) {
    const summary = s.closure?.summary ?? s.summary;
    return <section className="card stack shift-card" key={s.id}>
      <div className="shift-card-head"><span className="register-badge">{s.register_no === 4 ? "A" : s.register_no}</span>
        <div><h3>{registerLabel(s.register_no)} · {s.cashier_name}</h3><p>Desde {displayDate(s.started_at)} · {duration(s.started_at, null, now)}</p></div>{status(s)}</div>
      <div className="shift-figures"><div><span>Ventas</span><strong>{count.format(summary.sales)}</strong></div><div><span>Unidades</span><strong>{count.format(summary.units)}</strong></div>
        {admin && <div><span>Referencia</span><strong>{money(summary.usd)}</strong></div>}</div>
      {admin ? <CollectionTotals summaries={[summary]} /> : <ProductUnits summary={summary} open />}
      {warnings(s)}
      <div className="actions">{actions(s)}</div>
    </section>;
  }

  function historyRow(s: Shift) {
    const summary = s.closure?.summary ?? s.summary;
    const net = admin ? collectionTotals([summary]) : null;
    const open = expanded === s.id;
    return <article className={"shift-row" + (open ? " shift-row-open" : "")} key={s.id}>
      <div className="shift-row-main">
        <span className="register-badge">{s.register_no === 4 ? "A" : s.register_no}</span>
        <div className="shift-who"><h3>{registerLabel(s.register_no)} · {s.cashier_name}</h3>
          <p>{hour(s.started_at)} – {hour(s.ended_at!)}{localDay(s.ended_at!) !== s.business_day ? " (día siguiente)" : ""} · {duration(s.started_at, s.ended_at, now)}</p></div>
        <div className="shift-metric"><span>Ventas / unid.</span><strong>{count.format(summary.sales)} / {count.format(summary.units)}</strong></div>
        {net && <div className="shift-money"><strong>{money(net.USD, "USD")}</strong><small>{money(net.VES, "VES")} · {money(net.COP, "COP")}</small></div>}
        {status(s)}
        <div className="shift-row-actions">{actions(s)}
          <Button variant="ghost" aria-expanded={open} onClick={() => setExpanded(open ? null : s.id)}>{open ? "Ocultar" : "Ver detalle"}</Button></div>
      </div>
      {(admin ? open : true) && <div className="shift-detail">
        {admin && <><CollectionTotals summaries={[summary]} />
          <small>Total de referencia de las ventas: {money(summary.usd)}{summary.discounts ? " · Descuentos " + money(summary.discounts) : ""}. Los recuadros muestran el cobro real en cada moneda, descontando el cambio.</small></>}
        <ProductUnits summary={summary} open={!admin || open} />
        {s.closure && <small>Cierre versión {s.closure.revision} · {displayDate(s.closure.closed_at)}</small>}
      </div>}
      {warnings(s)}
    </article>;
  }

  return <>
    <Heading label="CONTROL DE CAJAS" title="Cierres por turno">{admin ? "Turnos de todas las cajas, con sus cobros por moneda. Cada turno pertenece a su fecha de apertura, aunque termine al día siguiente." : "Inicia y cierra tus turnos. Los turnos nocturnos mantienen la fecha de apertura hasta su cierre."}</Heading>
    {error && <Notice>{error}</Notice>}{notice && <Notice success>{notice}</Notice>}
    {!connected && <Notice>Conéctate para consultar, iniciar o cerrar turnos. Las ventas pueden continuar con el turno preparado en este dispositivo.</Notice>}
    {pending && <Notice>Sincroniza las ventas pendientes de este dispositivo antes de iniciar o cerrar un turno. Revisa también otros equipos que usen esta misma caja.</Notice>}
    <section className="card shift-filters" aria-label="Filtros de turnos">
      <div className="segmented" role="group" aria-label="Periodo">{periods.map((p) => <button key={p.id} type="button" aria-pressed={period === p.id} onClick={() => { setPeriod(p.id); setConfirm(null); setExpanded(null); }}>{p.label}</button>)}</div>
      {period === "day" && <Field label="Fecha de apertura"><input type="date" value={picked} max={today} onChange={(e) => { if (e.target.value) { setPicked(e.target.value); setConfirm(null); } }} /></Field>}
      {admin && <div className="segmented" role="group" aria-label="Caja"><button type="button" aria-pressed={register === "all"} onClick={() => setRegister("all")}>Todas las cajas</button>
        {registers.map((n) => <button key={n} type="button" aria-pressed={register === n} onClick={() => setRegister(n)}>{registerLabel(n)}</button>)}</div>}
      <div className="shift-filter-actions">
        <Button variant="ghost" disabled={!connected || busy || loading} onClick={() => void load()}><RefreshCw size={17} className={loading ? "spin" : undefined} /> Actualizar</Button>
        {admin && <Button variant="outline" disabled={!connected || busy || !history.length} onClick={() => void download(history)}><Download size={17} /> PDF consolidado de turnos</Button>}
        {data?.key === key && !ownActive.length && <Button disabled={busy || pending || op.connection !== "online"} onClick={() => void change()}>Iniciar turno</Button>}
      </div>
    </section>
    {admin && data?.key === key && <section className="card stack shift-overview">
      <div className="section-title"><div><h2>Cobros reales · {period === "week" ? "últimos 7 días" : period === "today" ? "hoy" : period === "yesterday" ? "ayer" : picked}{register === "all" ? "" : " · " + registerLabel(register)}</h2>
        <p>Turnos abiertos y cerrados del periodo. Cada moneda se suma en su valor original, descontando el cambio.</p></div></div>
      <CollectionTotals summaries={summaries} />
      <div className="shift-figures"><div><span>Ventas</span><strong>{count.format(sales)}</strong></div><div><span>Turnos cerrados</span><strong>{history.length}</strong></div><div><span>Turnos abiertos</span><strong>{active.length}</strong></div></div>
    </section>}
    {op.catalog?.sync_controls_enabled && <small>El cierre comprueba los pendientes que ya comunicaron los equipos. Si otro equipo está sin internet, sincronízalo antes de cerrar: sus operaciones nuevas aún no pueden conocerse desde aquí.</small>}
    {active.length > 0 && <><h2 className="shift-section"><span className="live-dot" aria-hidden /> Turnos abiertos</h2><div className="register-grid">{active.map(openCard)}</div></>}
    <h2 className="shift-section">Historial de turnos</h2>
    {historyDays.length ? historyDays.map((d) => <section key={d} className="card shift-day" aria-label={"Turnos del " + d}>
      <header><h3>{longDay(d)}</h3><span>{((n) => n + (n === 1 ? " turno" : " turnos"))(history.filter((s) => s.business_day === d).length)}</span></header>
      {history.filter((s) => s.business_day === d).sort((a, b) => a.register_no - b.register_no || a.started_at.localeCompare(b.started_at)).map(historyRow)}
    </section>) : <Empty>{loading && data?.key !== key ? "Cargando turnos…" : "No hay turnos cerrados en este periodo" + (register === "all" ? "" : " para " + registerLabel(register)) + "."}</Empty>}
    <Button variant="ghost" onClick={() => setLegacy(!legacy)}>{legacy ? "Ocultar historial anterior" : "Consultar cierres diarios anteriores al cambio"}</Button>
    {legacy && <DailyRegisters op={op} readOnly />}
  </>;
}
