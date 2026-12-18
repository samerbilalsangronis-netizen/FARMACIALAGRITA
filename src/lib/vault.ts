import Dexie, { type Table } from "dexie";
import type { Customer, Grant, HeldSale, Profile, QueuedSale } from "./domain";
import { currentBranch } from "./brand";
import type { BranchId } from "./branches";

export type Vault = { held?: HeldSale[]; deviceId?: string; deviceLabel?: string; profile: Profile; grant: Grant; sales: QueuedSale[]; customers?: Customer[]; pendingCustomers?: Customer[]; customerAliases?: Record<string, string>; clockOffset: number; lastActivity: number; lastSync: string | null };
type Envelope = { id: string; salt: Uint8Array<ArrayBuffer>; iv: Uint8Array<ArrayBuffer>; cipher: ArrayBuffer; revision: number };
export type VaultSession = { key: CryptoKey; row: Envelope; vault: Vault };
// Equipo recordado: la llave AES de la bóveda se guarda como CryptoKey no extraíble.
// El navegador puede usarla para abrir la bóveda, pero nadie puede leer ni copiar la llave.
type Remembered = { id: string; key: CryptoKey; role: Profile["role"]; saved_at: string };
export type RememberedUser = { username: string; role: Profile["role"] };

class LocalStore extends Dexie {
  envelopes!: Table<Envelope, string>;
  remembered!: Table<Remembered, string>;
  constructor(name: string) {
    super(name);
    this.version(1).stores({ envelopes: "id" });
    this.version(2).stores({ envelopes: "id", remembered: "id" });
  }
}

// Cada farmacia guarda sus dispositivos preparados en una base local distinta.
const stores = new Map<BranchId, LocalStore>();
function local() {
  const branch = currentBranch();
  let store = stores.get(branch.id);
  if (!store) { store = new LocalStore(branch.localDatabase); stores.set(branch.id, store); }
  return store;
}
const encode = new TextEncoder();
const decode = new TextDecoder();

async function keyFor(passphrase: string, salt: Uint8Array<ArrayBuffer>) {
  const input = await crypto.subtle.importKey("raw", encode.encode(passphrase), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", salt, iterations: 600_000, hash: "SHA-256" }, input,
    { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

export async function unlock(id: string, passphrase: string): Promise<VaultSession> {
  const row = await local().envelopes.get(id);
  if (!row) throw new Error("Este usuario aún debe preparar el dispositivo con internet.");
  const key = await keyFor(passphrase, row.salt);
  try {
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: row.iv, additionalData: encode.encode(id) }, key, row.cipher);
    return { key, row, vault: JSON.parse(decode.decode(plain)) };
  } catch {
    throw new Error("La clave del dispositivo es incorrecta.");
  }
}

export async function persist(session: VaultSession, vault: Vault): Promise<VaultSession> {
  const id = session.row.id;
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: encode.encode(id) }, session.key, encode.encode(JSON.stringify(vault)));
  const row = { ...session.row, iv, cipher, revision: session.row.revision + 1 };
  const db = local();
  await db.transaction("rw", db.envelopes, async () => {
    const current = await db.envelopes.get(id);
    if ((current?.revision ?? 0) !== session.row.revision) {
      throw new Error("Otra pestaña modificó el dispositivo. Bloquea y vuelve a abrir para recargar los datos.");
    }
    await db.envelopes.put(row);
  });
  return { key: session.key, row, vault };
}

export async function enroll(profile: Profile, passphrase: string, grant: Grant) {
  if (passphrase.length < 12) throw new Error("Usa una clave del dispositivo de al menos 12 caracteres.");
  const id = profile.username;
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await keyFor(passphrase, salt);
  const now = Date.now();
  const deviceId = crypto.randomUUID();
  const vault = { deviceId, deviceLabel: "Equipo " + profile.username + " · " + deviceId.slice(0,6), profile, grant, sales: [], clockOffset: Date.parse(grant.issued_at) - now, lastActivity: now, lastSync: null };
  return persist({ key, row: { id, salt, iv: new Uint8Array(), cipher: new ArrayBuffer(0), revision: 0 }, vault }, vault);
}

export async function hasVault(username: string) { return Boolean(await local().envelopes.get(username)); }
export function adjustedNow(vault: Vault) { return Date.now() + vault.clockOffset; }
export function expired(vault: Vault) {
  return Date.now() < vault.lastActivity - 60_000 || adjustedNow(vault) >= Date.parse(vault.grant.expires_at);
}

// Por seguridad, la administración nunca queda recordada: los equipos de caja los usan también las cajeras.
export async function remember(session: VaultSession) {
  if (session.vault.profile.role === "admin") throw new Error("La administración no se recuerda en los equipos: entra siempre con tu contraseña.");
  await local().remembered.put({ id: session.row.id, key: session.key, role: session.vault.profile.role, saved_at: new Date().toISOString() });
}
export async function forget(username: string) { await local().remembered.delete(username); }
export async function isRemembered(username: string) {
  const row = await local().remembered.get(username);
  return Boolean(row && row.role !== "admin");
}
/** Quita los usuarios de administración que quedaron recordados con versiones anteriores. Devuelve sus nombres. */
export async function forgetAdministrators() {
  const db = local();
  const admins = (await db.remembered.toArray()).filter((row) => row.role === "admin").map((row) => row.id);
  if (admins.length) await db.remembered.bulkDelete(admins);
  return admins;
}
export async function rememberedUsers(): Promise<RememberedUser[]> {
  const db = local();
  await forgetAdministrators();
  const rows = await db.remembered.toArray();
  const ready = await Promise.all(rows.map(async (row) => (await db.envelopes.get(row.id)) ? row : null));
  return ready.filter((row): row is Remembered => row !== null)
    .map((row) => ({ username: row.id, role: row.role })).sort((a, b) => a.username.localeCompare(b.username, "es"));
}

/** Abre la bóveda de un usuario recordado en este equipo, sin pedir la clave local. */
export async function unlockRemembered(id: string): Promise<VaultSession> {
  const db = local();
  const [row, saved] = await Promise.all([db.envelopes.get(id), db.remembered.get(id)]);
  if (!row || !saved || saved.role === "admin") throw new Error("Este equipo ya no recuerda a " + id + ". Entra con tu contraseña y la clave del dispositivo.");
  try {
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: row.iv, additionalData: encode.encode(id) }, saved.key, row.cipher);
    return { key: saved.key, row, vault: JSON.parse(decode.decode(plain)) };
  } catch {
    await db.remembered.delete(id);
    throw new Error("No se pudo abrir el equipo recordado. Entra con tu contraseña y la clave del dispositivo.");
  }
}
