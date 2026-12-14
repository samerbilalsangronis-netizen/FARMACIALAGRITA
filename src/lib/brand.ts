import { branches, isBranchId, type Branch, type BranchId } from "./branches";

const preferenceKey = "farmacia-sucursal";
let selected: BranchId | null = null;

// La farmacia se fija al cargar la pestaña y solo cambia desde la pantalla de acceso.
// Otra pestaña puede elegir otra farmacia sin afectar a la sesión abierta en esta.
export function currentBranch(): Branch {
  if (!selected) {
    const stored = typeof window === "undefined" ? null : window.localStorage.getItem(preferenceKey);
    selected = isBranchId(stored) ? stored : "farmaworld";
  }
  return branches[selected];
}

export function selectBranch(id: BranchId) {
  selected = id;
  try { window.localStorage.setItem(preferenceKey, id); } catch { /* La preferencia es opcional. */ }
  applyBranchTheme(id);
}

export function applyBranchTheme(id: BranchId = currentBranch().id) {
  document.documentElement.dataset.branch = id;
  document.title = branches[id].brand.name;
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", branches[id].themeColor);
}

// Se ejecuta antes de pintar la página para evitar un destello con la paleta de otra farmacia.
export const themeBootScript = `try{var b=localStorage.getItem(${JSON.stringify(preferenceKey)});if(b===${JSON.stringify("lagrita")})document.documentElement.dataset.branch=b}catch(e){}`;

export const currentBrand = () => currentBranch().brand;

export function pharmacyDisplayName(name?: string) {
  const configured = name?.trim();
  const branch = currentBranch();
  // El nombre predeterminado de la base ("Farmacia La Grita") se sustituye por la marca de cada farmacia.
  return configured && configured !== "Farmacia La Grita" ? configured : branch.brand.name;
}

export const rifLine = (rif: string) => rif ? "RIF " + rif : "";
