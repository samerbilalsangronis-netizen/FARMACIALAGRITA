import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { currentBranch } from "./brand";
import type { BranchId } from "./branches";

// La sesión vive en sessionStorage (se cierra con la pestaña) salvo que el usuario activo
// tenga este equipo recordado: entonces se guarda en localStorage y sobrevive a cierres y apagones.
let persistentSession = false;
// Varios usuarios recordados en el mismo equipo: cada uno conserva una copia de su propia sesión
// (por farmacia y usuario), así entrar con uno no obliga al otro a escribir su contraseña.
let activeUser: string | null = null;
const slotKey = (user: string) => "farmacia-sesion:" + currentBranch().id + ":" + user;
const sessionOwner = (value: string | null) => {
  try { const id = JSON.parse(value ?? "null")?.user?.id; return typeof id === "string" ? id : null; } catch { return null; }
};
const mainSessionKey = (key: string) => branchAuthKey(key) && key.endsWith("-auth-token");
/** Antes de reemplazar la sesión actual, guarda la del usuario recordado que la tenía. */
const preserveRemembered = (key: string, next: string | null) => {
  const previous = window.localStorage.getItem(key);
  const owner = sessionOwner(previous);
  if (previous && owner && owner !== sessionOwner(next)) window.localStorage.setItem(slotKey(owner), previous);
};
const authStorage = {
  getItem: (key: string) => window.sessionStorage.getItem(key) ?? window.localStorage.getItem(key),
  setItem: (key: string, value: string) => {
    if (mainSessionKey(key)) {
      const owner = sessionOwner(value);
      if (owner && persistentSession) window.localStorage.setItem(slotKey(owner), value);
      // Una renovación que termina después de cambiar de usuario no reemplaza la sesión del usuario abierto.
      if (owner && activeUser && owner !== activeUser) return;
      preserveRemembered(key, value);
    }
    (persistentSession ? window.localStorage : window.sessionStorage).setItem(key, value);
    (persistentSession ? window.sessionStorage : window.localStorage).removeItem(key);
  },
  removeItem: (key: string) => {
    if (mainSessionKey(key)) {
      const owner = sessionOwner(authStorage.getItem(key));
      if (owner) window.localStorage.removeItem(slotKey(owner));
    }
    window.sessionStorage.removeItem(key); window.localStorage.removeItem(key);
  },
};
const authKey = (key: string) => key.startsWith("sb-") && key.includes("-auth-token");
const branchAuthKey = (key: string) => {
  const own = currentBranch().authStorageKey;
  // FarmaWorld usa la clave por defecto de Supabase (sb-<proyecto>-auth-token).
  return own ? key === own || key.startsWith(own + "-") : authKey(key) && !key.startsWith("sb-lagrita-");
};

/** Mueve la sesión de la farmacia actual al almacenamiento persistente o de pestaña. */
export function keepSession(persistent: boolean) {
  persistentSession = persistent;
  const [from, to] = persistent ? [window.sessionStorage, window.localStorage] : [window.localStorage, window.sessionStorage];
  for (const key of Object.keys(from).filter(branchAuthKey)) { to.setItem(key, from.getItem(key)!); from.removeItem(key); }
  if (persistent) {
    for (const key of Object.keys(window.localStorage).filter(mainSessionKey)) {
      const value = window.localStorage.getItem(key); const owner = sessionOwner(value);
      if (owner && value) window.localStorage.setItem(slotKey(owner), value);
    }
  }
}

/** Usuario abierto en la app: solo su sesión puede quedar como sesión actual. */
export function setActiveSessionUser(user: string | null) { activeUser = user; }

/** Clave con la que Supabase guarda la sesión de la farmacia actual. */
function sessionKeyName() {
  const own = currentBranch().authStorageKey;
  if (own) return own;
  return "sb-" + new URL(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "http://local").hostname.split(".")[0] + "-auth-token";
}

/**
 * Pone como sesión actual la copia guardada de un usuario recordado en este equipo.
 * Devuelve true si el usuario queda con su sesión (y puede sincronizar sin contraseña).
 */
export function restoreStoredSession(user: string): boolean {
  if (storedSessionUser() === user) return true;
  const copy = window.localStorage.getItem(slotKey(user));
  if (!copy || sessionOwner(copy) !== user) return false;
  const key = sessionKeyName();
  preserveRemembered(key, copy);
  clearSession();
  persistentSession = true;
  window.localStorage.setItem(sessionKeyName(), copy);
  return true;
}

/** Borra las sesiones guardadas (copias y la actual persistente) de estos nombres de usuario. */
export function forgetStoredSessionsOf(usernames: string[]) {
  if (!usernames.length) return;
  const named = (value: string | null) => {
    try { const email = JSON.parse(value ?? "null")?.user?.email; return typeof email === "string" && usernames.includes(email.split("@")[0]); } catch { return false; }
  };
  const prefix = "farmacia-sesion:" + currentBranch().id + ":";
  for (const key of Object.keys(window.localStorage)) {
    if ((key.startsWith(prefix) || mainSessionKey(key)) && named(window.localStorage.getItem(key))) window.localStorage.removeItem(key);
  }
}

/** Borra la copia de sesión de un usuario que este equipo deja de recordar. */
export function forgetStoredSession(user: string) { window.localStorage.removeItem(slotKey(user)); }

/** Borra la sesión guardada de la farmacia actual en ambos almacenamientos. */
export function clearSession() {
  for (const store of [window.sessionStorage, window.localStorage]) for (const key of Object.keys(store).filter(branchAuthKey)) store.removeItem(key);
}

/** Id del usuario con sesión guardada en este equipo para la farmacia actual, si existe. */
// Se lee del almacenamiento sin red: sin internet el token puede estar vencido y aun así
// identificar al usuario; al volver la conexión Supabase lo renueva o pide reconectar.
export function storedSessionUser(): string | null {
  for (const store of [window.sessionStorage, window.localStorage]) {
    for (const key of Object.keys(store).filter((key) => branchAuthKey(key) && key.endsWith("-auth-token"))) {
      try { const id = JSON.parse(store.getItem(key) ?? "null")?.user?.id; if (typeof id === "string") return id; } catch { /* Sesión ilegible: se ignora. */ }
    }
  }
  return null;
}

// Un cliente por farmacia: cada uno consulta su esquema y guarda su propia sesión.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const clients = new Map<BranchId, SupabaseClient<any, string>>();
export function supabase() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) throw new Error("Configura la conexión con Supabase para activar el sistema.");
  const branch = currentBranch();
  let client = clients.get(branch.id);
  if (!client) {
    // Si hay una sesión recordada, se mantiene persistente aunque el cliente la renueve antes de abrir el equipo.
    if (Object.keys(window.localStorage).some(branchAuthKey)) persistentSession = true;
    client = createClient(url, key, {
      db: { schema: branch.schema },
      auth: { storage: authStorage, detectSessionInUrl: false, ...(branch.authStorageKey ? { storageKey: branch.authStorageKey } : {}) },
      global: { fetch: (input, options) => {
        const timeout = AbortSignal.timeout(8_000);
        return fetch(input, { ...options, signal: options?.signal ? AbortSignal.any([timeout, options.signal]) : timeout });
      } },
    });
    clients.set(branch.id, client);
  }
  return client;
}

const login = (username: string, password: string) => fetch("/api/login", {
  method: "POST", headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ username, password, pharmacy: currentBranch().id }),
});

export async function rpc<T>(name: string, args?: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase().rpc(name, args);
  if (error) throw new Error(error.message);
  return data as T;
}

export async function signIn(username: string, password: string) {
  const response = await login(username, password);
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || "No se pudo iniciar sesión.");
  const { error } = await supabase().auth.setSession(body);
  if (error) throw new Error(error.message);
}

// La autorización administrativa es temporal y no sustituye la sesión de la cajera.
export async function administratorRpc<T>(name: string, args: Record<string, unknown>, username: string, password: string): Promise<T> {
  const response = await login(username, password);
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || "No se pudo autorizar la anulación.");
  const temporary = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!, {
    db: { schema: currentBranch().schema },
    auth: { storageKey: "farmacia-admin-approval", persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { headers: { Authorization: "Bearer " + body.access_token } },
  });
  const { data, error } = await temporary.rpc(name, args);
  if (error) throw new Error(error.message);
  return data as T;
}
