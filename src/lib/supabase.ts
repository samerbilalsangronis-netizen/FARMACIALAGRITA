import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { currentBranch } from "./brand";
import type { BranchId } from "./branches";

// La sesión vive en sessionStorage (se cierra con la pestaña) salvo que el usuario activo
// tenga este equipo recordado: entonces se guarda en localStorage y sobrevive a cierres y apagones.
let persistentSession = false;
const authStorage = {
  getItem: (key: string) => window.sessionStorage.getItem(key) ?? window.localStorage.getItem(key),
  setItem: (key: string, value: string) => {
    (persistentSession ? window.localStorage : window.sessionStorage).setItem(key, value);
    (persistentSession ? window.sessionStorage : window.localStorage).removeItem(key);
  },
  removeItem: (key: string) => { window.sessionStorage.removeItem(key); window.localStorage.removeItem(key); },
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
}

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
