"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { heldSalesLimit, type Catalog, type Customer, type Grant, type HeldSale, type Profile, type QueuedSale, type Receipt } from "./domain";
import { adjustedNow, enroll, expired, forget, forgetAdministrators, hasVault, isRemembered, persist, remember, unlock, unlockRemembered, type Vault, type VaultSession } from "./vault";
import { administratorRpc, clearSession, forgetStoredSession, forgetStoredSessionsOf, keepSession, restoreStoredSession, rpc, setActiveSessionUser, signIn, supabase } from "./supabase";

import { applyPendingResolution, pendingEntries, type PendingResolution } from "./pending-sales";

export type Connection = "online" | "offline" | "syncing" | "error";
// Sin sesión válida, el servidor atiende como visitante y responde "permission denied for function ...".
const sessionLost = (message: string) => /JWT.*expired|invalid.*JWT|refresh token.*invalid|refresh token.*expired|permission denied for function/i.test(message);
const accessError = (error: unknown) => {
  const message = error instanceof Error ? error.message : "";
  if (!message) return "No se pudo completar la operación.";
  return /permission denied for function/i.test(message)
    ? "La sesión con el servidor se cerró en este equipo. Pulsa Reconectar (o Cambiar de usuario) e ingresa tu contraseña."
    : message;
};
export { accessError };

export function useOperation() {
  const [profile, setProfile] = useState<Profile | null>(null);
  const [local, setLocal] = useState<Vault | null>(null);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [connection, setConnection] = useState<Connection>("offline");
  const [remoteCustomers, setRemoteCustomers] = useState<Customer[]>([]);
  const [receipts, setReceipts] = useState<Receipt[]>([]);
  const [remotePending, setRemotePending] = useState<Receipt[]>([]);
  const [prepared, setPrepared] = useState(false);
  const [workerReady, setWorkerReady] = useState(false);
  const [syncProblem, setSyncProblem] = useState("");
  const [held, setHeld] = useState<HeldSale[]>([]);
  const [remembered, setRemembered] = useState(false);
  const heldMemory = useRef<HeldSale[]>([]);
  const historyLimit = useRef(500);
  const [historyTruncated, setHistoryTruncated] = useState(false);
  const session = useRef<VaultSession | null>(null);
  const active = useRef<Profile | null>(null);
  const actionQueue = useRef<Promise<unknown>>(Promise.resolve());
  const authenticated = useRef(false);
  const syncInFlight = useRef<Promise<void> | null>(null);

  const serialize = useCallback(<T,>(action: () => Promise<T>): Promise<T> => {
    const result = actionQueue.current.then(action, action);
    actionQueue.current = result.catch(() => undefined);
    return result;
  }, []);

  const refreshHistory = useCallback(async (limit = historyLimit.current, isCurrent = () => Boolean(active.current)) => {
    const rows: Receipt[] = [];
    let hasMore = false;
    for (let offset = 0; offset < limit; offset += 500) {
      const { data, error } = await supabase().from("sales")
        .select("id,occurred_at,cashier_name,customer_id,customer_name,customer:customers(document),total,discount,fiscal_status,reconciliation,sale_items(product_id,name,quantity,unit_price),sale_payments(currency,method,amount,change_amount,usd,rate),fiscal_transfers(invoice,fiscal_date,note)")
        .order("occurred_at", { ascending: false }).order("id", { ascending: false }).range(offset, offset + 500);
      if (error) throw new Error(error.message);
      if (!isCurrent()) return;
      const sales = data.slice(0, 500) as unknown as (Receipt & { customer?: { document: string } | null })[];
      rows.push(...sales.map(({ customer, ...sale }) => ({ ...sale, customer_document: customer?.document })));
      hasMore = data.length > 500;
      if (!hasMore) break;
    }
    if (!isCurrent()) return;
    historyLimit.current = limit;
    setReceipts(rows);
    setHistoryTruncated(hasMore);
  }, []);

  const loadMoreHistory = useCallback(() => serialize(async () => {
    if (!authenticated.current) throw new Error("Conéctate para cargar más operaciones.");
    await refreshHistory(historyLimit.current + 500);
  }), [refreshHistory, serialize]);

  async function obtainProfile() {
    const { data: identity, error: identityError } = await supabase().auth.getUser();
    if (identityError || !identity.user) throw new Error("Vuelve a iniciar sesión para sincronizar.");
    const { data, error } = await supabase().from("profiles").select("id,username,role").eq("id", identity.user.id).eq("active", true).single();
    if (error || !data) throw new Error("El usuario no tiene acceso activo.");
    return data as Profile;
  }

  async function updateVault(next: Vault) {
    const current = session.current;
    if (!current) throw new Error("Desbloquea primero el dispositivo.");
    session.current = await persist(current, { ...next, lastActivity: Date.now() });
    setLocal(session.current.vault);
  }


  const refreshCustomers = useCallback(async (isCurrent: () => boolean) => {
    const rows: Customer[] = [];
    for (let offset = 0; ; offset += 500) {
      const { data, error } = await supabase().from("customers").select("id,name,document,phone")
        .order("id").range(offset, offset + 499);
      if (error) throw new Error(error.message);
      if (!isCurrent()) return;
      rows.push(...data);
      if (data.length < 500) break;
    }
    await serialize(async () => {
      if (!isCurrent()) return;
      const stored = session.current?.vault;
      if (stored && JSON.stringify(stored.customers) !== JSON.stringify(rows)) {
        await updateVault({ ...stored, customers: rows });
      }
      setRemoteCustomers(rows);
    });
  }, [serialize]);

  const syncCustomers = useCallback(async (ownerId: string, isCurrent: () => boolean) => {
    let failure = "";
    const pending = session.current?.vault.pendingCustomers ?? [];
    for (const customer of pending) {
      if (!isCurrent() || !navigator.onLine) break;
      try {
        // A second device may have already registered this document for the same operator.
        const { data, error } = await supabase().from("customers").select("id,name,document,phone")
          .eq("owner_id", ownerId).eq("document", customer.document).maybeSingle();
        if (error) throw new Error(error.message);
        const saved: Customer = data ?? {
          ...customer,
          id: await rpc<string>("save_customer", { data: customer }),
        };
        await serialize(async () => {
          const latest = session.current?.vault;
          if (!latest || !isCurrent()) return;
          const sales = latest.sales.map((sale) => sale.payload.customer_id === customer.id ? {
            payload: { ...sale.payload, customer_id: saved.id },
            receipt: { ...sale.receipt, customer_id: saved.id, customer_name: saved.name, customer_document: saved.document },
          } : sale);
          await updateVault({
            ...latest, sales,
            customers: [...(latest.customers ?? []).filter((row) => row.id !== saved.id), saved],
            pendingCustomers: latest.pendingCustomers?.filter((row) => row.id !== customer.id),
            customerAliases: { ...latest.customerAliases, [customer.id]: saved.id },
          });
        });
      } catch (error) {
        failure ||= accessError(error);
      }
    }
    return failure;
  }, [serialize]);

  const reportPending = useCallback(async (sameSession: () => boolean) => {
    const stored = await serialize(async () => {
      const current = session.current?.vault;
      if (!current || !sameSession()) return null;
      if (!current.deviceId) { const deviceId = crypto.randomUUID(); await updateVault({ ...current, deviceId, deviceLabel: "Equipo " + current.profile.username + " · " + deviceId.slice(0,6) }); }
      return session.current!.vault;
    });
    if (!stored) return;
    const entries = pendingEntries(stored.sales);
    if (!entries.length) return;
    const resolutions = await rpc<PendingResolution[]>("report_pending_sales", { device: stored.deviceId, device_label: stored.deviceLabel ?? "Equipo " + stored.profile.username, entries });
    if (!sameSession() || !resolutions.some(r => r.state !== "pending")) return;
    await serialize(async () => {
      const current = session.current?.vault;
      if (!current || !sameSession()) return;
      const byId = new Map(resolutions.map(r => [r.id,r]));
      await updateVault({ ...current, sales: current.sales.map(s => ({ ...s, receipt: byId.has(s.payload.id) ? applyPendingResolution(s.receipt, byId.get(s.payload.id)!) : s.receipt })) });
    });
  }, [serialize]);

  const sync = useCallback((renew = false): Promise<void> => {
    if (syncInFlight.current) {
      return renew ? syncInFlight.current.then(() => sync(renew)) : syncInFlight.current;
    }
    const user = active.current;
    const sameSession = () => active.current === user && authenticated.current;
    if (!user) return Promise.resolve();
    if (!authenticated.current || !navigator.onLine) {
      setConnection("offline");
      return Promise.resolve();
    }
    const operation = (async () => {
      let currentCatalog: Catalog;
      try {
        currentCatalog = await rpc<Catalog>("catalog");
      } catch (error) {
        if (!sameSession()) return;
        const message = accessError(error);
        const network = /fetch|network|offline|timeout|abort|timed out|conexión|load failed/i.test(message) || !navigator.onLine;
        if (sessionLost(error instanceof Error ? error.message : "")) {
          authenticated.current = false;
          setConnection("offline"); setSyncProblem("Reconecta tu usuario para sincronizar. El dispositivo sigue desbloqueado."); return;
        }
        setConnection(network ? "offline" : "error");
        setSyncProblem(network ? "" : message);
        return;
      }
      if (!sameSession()) return;
      setSyncProblem("");
      setConnection("syncing");
      try {
        let problem = await syncCustomers(user.id, sameSession);
        if (currentCatalog.sync_controls_enabled) await reportPending(sameSession);
        const stored = session.current?.vault;
        if (stored) {
          const pending = stored.sales.filter(({ receipt }) => receipt.local);
          const results = new Map<string, Receipt>();
          for (const sale of pending) {
            if (!sameSession() || !navigator.onLine) break;
            if (stored.pendingCustomers?.some((customer) => customer.id === sale.payload.customer_id)) continue;
            try {
              const result = await rpc<{ id: string; reconciliation: boolean }>("confirm_sale", { data: sale.payload });
              results.set(sale.payload.id, { ...sale.receipt, local: undefined, error: undefined, reconciliation: result.reconciliation });
            } catch (error) {
              const message = accessError(error);
              results.set(sale.payload.id, { ...sale.receipt, local: "error", error: message });
              if (/fetch|network|offline|timeout|abort|timed out|load failed/i.test(message)) break;
            }
          }
          if (results.size && sameSession()) await serialize(async () => {
            const current = session.current?.vault;
            if (current && sameSession()) await updateVault({ ...current, sales: current.sales.map(s => ({ ...s, receipt: results.get(s.payload.id) ?? s.receipt })) });
          });
          const failure = [...results.values()].find((receipt) => receipt.local);
          const rateChanged = currentCatalog.rate?.id !== stored.grant.catalog.rate?.id;
          const modeChanged = currentCatalog.sync_controls_enabled !== stored.grant.catalog.sync_controls_enabled ||
            currentCatalog.payment_rules_enabled !== stored.grant.catalog.payment_rules_enabled ||
            JSON.stringify(currentCatalog.methods) !== JSON.stringify(stored.grant.catalog.methods) ||
            currentCatalog.settings.stock_tracking !== stored.grant.catalog.settings.stock_tracking ||
            currentCatalog.pricing_enabled !== stored.grant.catalog.pricing_enabled ||
            currentCatalog.simple_pricing_enabled !== stored.grant.catalog.simple_pricing_enabled ||
            currentCatalog.admin_shifts_enabled !== stored.grant.catalog.admin_shifts_enabled ||
            currentCatalog.settings.markup_percent !== stored.grant.catalog.settings.markup_percent;
          const storedPrices = new Map(stored.grant.catalog.products.map((p) => [p.id, p.price_id]));
          const priceChanged = currentCatalog.products.length !== storedPrices.size ||
            currentCatalog.products.some((p) => !storedPrices.has(p.id) || storedPrices.get(p.id) !== p.price_id);
          const changed = results.size > 0 || renew || rateChanged || modeChanged || priceChanged || expired(stored) ||
            Date.now() - Date.parse(stored.grant.issued_at) > 5 * 60_000;
          if (changed && sameSession() && navigator.onLine) {
            const grant = await rpc<Grant>("authorize_device");
            await serialize(async () => {
              const latest = session.current?.vault;
              if (!latest || !sameSession()) return;
              const sales = latest.sales.map((sale) => ({ ...sale, receipt: results.get(sale.payload.id) ?? sale.receipt }));
              await updateVault({
                ...latest, grant, clockOffset: Date.parse(grant.issued_at) - Date.now(),
                sales: [...sales.filter((sale) => sale.receipt.local), ...sales.filter((sale) => !sale.receipt.local).slice(-100)],
                lastSync: failure || problem ? latest.lastSync : new Date().toISOString(),
              });
              currentCatalog = grant.catalog;
            });
          }
          if (failure) problem = failure.error ?? "Hay ventas pendientes de revisión.";
          else if (problem) problem = "Hay clientes pendientes de sincronizar. " + problem;
        }
        if (!sameSession()) return;
        if (!navigator.onLine) { setConnection("offline"); return; }
        setCatalog(currentCatalog);
        if (currentCatalog.sync_controls_enabled) {
          await reportPending(sameSession);
          if (!session.current?.vault.sales.some(s => s.receipt.local) && !session.current?.vault.pendingCustomers?.length) problem = "";
        }
        await Promise.all([refreshHistory(historyLimit.current, sameSession), refreshCustomers(sameSession),
          currentCatalog.sync_controls_enabled ? rpc<Receipt[]>("pending_sale_records").then(rows => { if (sameSession()) setRemotePending(rows); }) : Promise.resolve(),
        ]);
        if (!sameSession()) return;
        setSyncProblem(problem);
        setConnection(!navigator.onLine ? "offline" : problem ? "error" : "online");
      } catch (error) {
        if (!sameSession()) return;
        setSyncProblem(accessError(error));
        setConnection(navigator.onLine ? "error" : "offline");
      }
    })();
    const running = operation.finally(() => { syncInFlight.current = null; });
    syncInFlight.current = running;
    return running;
  }, [refreshHistory, refreshCustomers, serialize, syncCustomers, reportPending]);

  useEffect(() => {
    if (process.env.NODE_ENV === "production" && "serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js", { updateViaCache: "none" })
        .then(() => navigator.serviceWorker.ready)
        .then(() => setWorkerReady(true)).catch(() => setWorkerReady(false));
    }
    const reconnect = () => void sync(true);
    const offline = () => setConnection("offline");
    const interval = window.setInterval(() => { if (document.visibilityState === "visible") void sync(); }, 45_000);
    window.addEventListener("online", reconnect);
    window.addEventListener("offline", offline);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener("online", reconnect);
      window.removeEventListener("offline", offline);
    };
  }, [sync]);

  // Abre la bóveda ya descifrada. Si este equipo guarda la sesión del mismo usuario, sincroniza sin pedir la contraseña.
  async function openVault(stored: VaultSession, rememberedHere: boolean) {
    // Cada usuario recordado usa su propia sesión guardada, aunque otro haya entrado después en este equipo.
    const linked = rememberedHere && restoreStoredSession(stored.vault.profile.id);
    if (expired(stored.vault) && !(linked && navigator.onLine)) throw new Error("El acceso sin conexión venció. Conéctate e inicia sesión con tu contraseña para renovarlo.");
    setActiveSessionUser(stored.vault.profile.id);
    if (rememberedHere) keepSession(true);
    session.current = stored;
    active.current = stored.vault.profile;
    authenticated.current = linked;
    setProfile(active.current);
    setLocal(stored.vault);
    heldMemory.current = stored.vault.held ?? [];
    setHeld(heldMemory.current);
    setCatalog(stored.vault.grant.catalog);
    setPrepared(true);
    setRemembered(rememberedHere);
    setConnection("offline");
    if (linked) void sync(true);
  }

  /** Entra con un usuario recordado en este equipo, sin contraseña ni clave local. */
  async function openRemembered(username: string) {
    const stored = await unlockRemembered(username);
    if (stored.vault.profile.role === "admin") {
      await forget(username); forgetStoredSession(stored.vault.profile.id);
      throw new Error("Por seguridad, la administración ya no se recuerda en este equipo. Entra con tu contraseña.");
    }
    await openVault(stored, true);
  }

  /** Limpia en este equipo los accesos de administración recordados por versiones anteriores. */
  const dropRememberedAdministrators = useCallback(async () => {
    forgetStoredSessionsOf(await forgetAdministrators());
  }, []);

  async function login(username: string, password: string, offlineMode: boolean) {
    if (offlineMode) {
      const stored = await unlock(username, password);
      await openVault(stored, await isRemembered(username));
      return;
    }
    if (active.current && active.current.username !== username) throw new Error("Vuelve a conectar con el mismo usuario.");
    await signIn(username, password);
    const p = await obtainProfile();
    if (session.current && session.current.vault.profile.id !== p.id) throw new Error("Esta sesión pertenece a otra cuenta.");
    setActiveSessionUser(p.id);
    const snapshot = await rpc<Catalog>("catalog");
    const ready = await hasVault(p.username);
    const rememberedHere = ready && p.role !== "admin" && await isRemembered(p.username);
    if (p.role === "admin") { await forget(p.username); forgetStoredSession(p.id); }
    keepSession(rememberedHere);
    if (rememberedHere && !session.current) {
      try {
        const stored = await unlockRemembered(p.username);
        if (stored.vault.profile.id === p.id) {
          session.current = stored;
          setLocal(stored.vault);
          heldMemory.current = mergeHeld(stored.vault.held);
          setHeld(heldMemory.current);
        }
      } catch { /* Sin llave recordada: se desbloquea con la clave local como antes. */ }
    }
    setRemembered(rememberedHere && Boolean(session.current));
    active.current = p;
    authenticated.current = true;
    setProfile(p);
    setCatalog(snapshot);
    setPrepared(ready);
    setConnection("online");
    if (session.current) await sync(true);
    else await Promise.all([refreshHistory(), refreshCustomers(() => active.current === p && authenticated.current),
      snapshot.sync_controls_enabled ? rpc<Receipt[]>("pending_sale_records").then(rows => { if (active.current === p && authenticated.current) setRemotePending(rows); }) : Promise.resolve(),
    ])
      .catch((error) => setSyncProblem(accessError(error)));
  }

  async function prepare(passphrase: string, remember_ = false) {
    await serialize(async () => {
      const p = active.current;
      const rememberHere = remember_ && p?.role !== "admin";
      if (!p || !authenticated.current) throw new Error("Inicia sesión con internet para preparar este dispositivo.");
      const grant = await rpc<Grant>("authorize_device");
      if (await hasVault(p.username)) {
        const stored = await unlock(p.username, passphrase);
        if (stored.vault.profile.id !== p.id) throw new Error("La autorización local pertenece a otra cuenta.");
        session.current = stored;
        await updateVault({ ...stored.vault, profile: p, grant, clockOffset: Date.parse(grant.issued_at) - Date.now(), held: mergeHeld(stored.vault.held) });
      } else {
        session.current = await enroll(p, passphrase, grant);
        if (heldMemory.current.length) await updateVault({ ...session.current.vault, held: heldMemory.current });
        setLocal(session.current.vault);
      }
      heldMemory.current = session.current.vault.held ?? [];
      setHeld(heldMemory.current);
      if (rememberHere) await remember(session.current); else { await forget(p.username); forgetStoredSession(p.id); }
      keepSession(rememberHere);
      setRemembered(rememberHere);
      setPrepared(true);
      setCatalog(grant.catalog);
      void navigator.storage?.persist?.();
    });
    await sync(true);
  }

  async function queue(sale: QueuedSale) {
    await serialize(async () => {
      const stored = session.current?.vault;
      if (!stored || expired(stored)) throw new Error("La autorización del dispositivo venció. Conéctate y renueva el acceso.");
      if (stored.sales.some(({ payload }) => payload.id === sale.payload.id)) return;
      if (sale.payload.grant_id !== stored.grant.id) throw new Error("El catálogo se actualizó. Revisa los importes y vuelve a confirmar.");
      for (const item of sale.payload.items) {
        const product = stored.grant.catalog.products.find((p) => p.id === item.product_id && p.active && p.price !== null && p.price_id === item.price_id);
        // La existencia no limita la venta: el servidor la marca para conciliar y la importación diaria la corrige.
        if (!product || !Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > 10000) {
          throw new Error("El catálogo local cambió. Revisa los productos y cantidades.");
        }
      }
      if (stored.sales.filter(({ receipt }) => receipt.local).length >= 1000) {
        throw new Error("Sincroniza las ventas pendientes antes de seguir registrando.");
      }
      const customerId = sale.payload.customer_id;
      const saved = customerId && stored.customers?.find((row) => row.id === stored.customerAliases?.[customerId]);
      const queued = saved ? {
        payload: { ...sale.payload, customer_id: saved.id },
        receipt: { ...sale.receipt, customer_id: saved.id, customer_name: saved.name, customer_document: saved.document },
      } : sale;
      await updateVault({ ...stored, sales: [...stored.sales, queued] });
    });
    void (syncInFlight.current ? syncInFlight.current.then(() => sync()) : sync());
  }

  function mergeHeld(stored: HeldSale[] = []) {
    const ids = new Set(stored.map((entry) => entry.id));
    return [...stored, ...heldMemory.current.filter((entry) => !ids.has(entry.id))].slice(-heldSalesLimit);
  }

  // Facturas en espera: se guardan cifradas en el dispositivo si está desbloqueado, o en memoria
  // hasta prepararlo. Retira la factura indicada y guarda la actual en una sola operación.
  async function swapHeld(take: string | null, put: HeldSale | null): Promise<HeldSale | null> {
    return serialize(async () => {
      if (!active.current) throw new Error("Inicia sesión para pausar facturas.");
      const stored = session.current?.vault;
      const current = stored ? stored.held ?? [] : heldMemory.current;
      const taken = take ? current.find((entry) => entry.id === take) ?? null : null;
      if (take && !taken) throw new Error("La factura en espera ya no está disponible.");
      const next = current.filter((entry) => entry.id !== take && entry.id !== put?.id);
      if (put) {
        if (next.length >= heldSalesLimit) throw new Error("Hay " + heldSalesLimit + " facturas en espera. Retoma o descarta alguna antes de pausar otra.");
        next.push(put);
      }
      if (stored) await updateVault({ ...stored, held: next });
      heldMemory.current = next;
      setHeld(next);
      return taken;
    });
  }

  async function registerCustomer(form: FormData) {
    const name = String(form.get("name") ?? "").trim();
    const document = String(form.get("document") ?? "").trim().toUpperCase();
    const phone = String(form.get("phone") ?? "").trim();
    const notes = String(form.get("notes") ?? "").trim();
    if (!name || name.length > 160 || !document || document.length > 40 || phone.length > 40 || notes.length > 400) {
      throw new Error("Revisa el nombre, el documento y los datos de contacto.");
    }
    const customer = await serialize(async () => {
      const user = active.current;
      if (!user) throw new Error("Inicia sesión para registrar clientes.");
      const stored = session.current?.vault;
      const existing = [...(stored?.pendingCustomers ?? []), ...(stored?.customers ?? remoteCustomers)]
        .find((row) => row.document === document);
      if (existing) return existing;
      const data = { id: crypto.randomUUID(), name, document, phone, notes };
      if (stored && !expired(stored)) {
        const pending = stored.pendingCustomers ?? [];
        if (pending.length >= 1000) throw new Error("Sincroniza los clientes pendientes antes de seguir registrando.");
        await updateVault({ ...stored, pendingCustomers: [...pending, data] });
        return data;
      }
      if (!authenticated.current || !navigator.onLine) {
        throw new Error("Prepara o renueva el acceso del dispositivo para registrar clientes sin internet.");
      }
      const id = await rpc<string>("save_customer", { data });
      const saved = { ...data, id };
      setRemoteCustomers((rows) => [...rows.filter((row) => row.id !== id), saved]);
      if (stored) await updateVault({ ...stored, customers: [...(stored.customers ?? []).filter((row) => row.id !== id), saved] });
      return saved;
    });
    void (syncInFlight.current ? syncInFlight.current.then(() => sync()) : sync());
    return customer;
  }

  /** Activa o quita "Recordar este equipo" para el usuario abierto, sin volver a pedir la clave. */
  async function rememberDevice(on: boolean) {
    await serialize(async () => {
      const current = session.current;
      if (!current) throw new Error("Desbloquea el dispositivo para cambiar esta opción.");
      if (on && current.vault.profile.role === "admin") throw new Error("La administración no se recuerda en los equipos: entra siempre con tu contraseña.");
      if (on) await remember(current); else { await forget(current.row.id); forgetStoredSession(current.vault.profile.id); }
      keepSession(on);
      setRemembered(on);
    });
  }

  // "Cambiar de usuario": cierra la vista actual. Un usuario recordado conserva su sesión en el equipo;
  // los demás cierran la sesión y deben volver a escribir sus claves.
  const lock = useCallback(async () => {
    await serialize(async () => {
      const keep = remembered;
      // Solo se cierra la sesión del servidor si es la de este usuario: un usuario abierto sin conexión
      // no debe cerrar la sesión guardada de otro usuario recordado en el equipo.
      const ownSession = authenticated.current;
      setRemembered(false);
      session.current = null;
      active.current = null;
      authenticated.current = false;
      heldMemory.current = []; setHeld([]);
      setProfile(null); setLocal(null); setCatalog(null); setRemoteCustomers([]); setReceipts([]); setRemotePending([]); setSyncProblem("");
      historyLimit.current = 500; setHistoryTruncated(false); setPrepared(false); setConnection("offline");
      setActiveSessionUser(null);
      if (keep || !ownSession) return;
      try { await supabase().auth.signOut({ scope: "local" }); } catch { /* La sesión guardada se borra abajo. */ }
      clearSession();
    });
  }, [serialize, remembered]);

  // La clave abre la bóveda una sola vez por sesión. Solo el bloqueo manual la cierra.
  async function renewDevice() {
    if (!session.current) throw new Error("Desbloquea el dispositivo una vez para esta sesión.");
    if (!navigator.onLine || !authenticated.current) throw new Error("Reconecta tu usuario con internet para renovar el acceso; la bóveda permanece desbloqueada.");
    await sync(true);
    if (session.current && expired(session.current.vault)) throw new Error("No se pudo renovar la autorización. Revisa la conexión.");
  }

  async function cancelSale(receipt: Receipt, reason: string, credentials?: { username: string; password: string }) {
    const user = active.current;
    if (!user || !authenticated.current || !navigator.onLine) throw new Error("Conéctate para verificar y anular sin duplicar operaciones.");
    const sameSession = () => active.current === user && authenticated.current;
    if (syncInFlight.current) await syncInFlight.current;
    if (session.current?.vault.grant.catalog.sync_controls_enabled || catalog?.sync_controls_enabled) {
      await reportPending(sameSession);
      const args = { sale: receipt.id, reason: reason.trim() };
      const result = user.role === "admin" ? await rpc<PendingResolution>("cancel_sale_operation",args) :
        credentials ? await administratorRpc<PendingResolution>("cancel_sale_operation",args,credentials.username,credentials.password) : null;
      if (!result) throw new Error("La administradora debe autorizar la anulación.");
      if (!sameSession()) return;
      await serialize(async () => {
        const stored = session.current?.vault;
        if (stored && sameSession()) await updateVault({ ...stored, sales: stored.sales.map(s => s.payload.id === receipt.id ? { ...s, receipt: applyPendingResolution(s.receipt,{...result,id:receipt.id}) } : s) });
      });
    } else {
      if (receipt.local) throw new Error("Falta aplicar la actualización de pendientes en Supabase antes de cancelar esta operación.");
      if (user.role !== "admin") throw new Error("La administradora debe autorizar la anulación.");
      await rpc("set_fiscal_status",{sale:receipt.id,next_status:"void",note:reason.trim()});
    }
    await sync(true);
  }

  async function invalidateShift(shift: string) {
    await serialize(async () => {
      const stored = session.current?.vault;
      if (stored && stored.grant.shift_id === shift) {
        await updateVault({ ...stored, grant: { ...stored.grant, shift_id: null, shift_required: true } });
      }
    });
  }

  const wallClock = () => local ? adjustedNow(local) : Date.now();
  const customers = [...(local?.customers ?? remoteCustomers), ...(local?.pendingCustomers ?? [])]
    .sort((left, right) => left.name.localeCompare(right.name, "es"));
  const merged = new Map(receipts.map((r) => [r.id, r]));
  for (const entry of remotePending) {
    const known = merged.get(entry.id);
    if (!known) merged.set(entry.id, entry);
    else if (entry.fiscal_status === "void") merged.set(entry.id, { ...known, fiscal_status: "void", local: undefined, error: undefined, cancellation_reason: entry.cancellation_reason, device_label: entry.device_label });
  }
  for (const entry of local?.sales ?? []) if (!merged.has(entry.receipt.id)) merged.set(entry.receipt.id, entry.receipt);
  return {
    profile, catalog, local, connection, prepared, workerReady, syncProblem, historyTruncated, needsReconnect: Boolean(profile && !authenticated.current),
    receipts: [...merged.values()].sort((a, b) => b.occurred_at.localeCompare(a.occurred_at)),
    customers,
    held, swapHeld, remembered, rememberDevice, openRemembered, dropRememberedAdministrators,
    registerCustomer, login, prepare, queue, lock, sync, wallClock, loadMoreHistory, invalidateShift, renewDevice, cancelSale,
  };
}
export type Operation = ReturnType<typeof useOperation>;
