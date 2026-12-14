import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { currentBranch } from "./brand";
import type { BranchId } from "./branches";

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
    client = createClient(url, key, {
      db: { schema: branch.schema },
      auth: { storage: window.sessionStorage, detectSessionInUrl: false, ...(branch.authStorageKey ? { storageKey: branch.authStorageKey } : {}) },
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
