// Farmacias que comparten la app y el proyecto de Supabase. Cada una usa su propio
// esquema de base de datos, sus propias cuentas y su propio almacenamiento local.
export const branchIds = ["farmaworld", "lagrita"] as const;
export type BranchId = typeof branchIds[number];

export type Branch = {
  id: BranchId;
  label: string;
  schema: string;
  /** Nombre de la base IndexedDB. FarmaWorld conserva el nombre original para no perder colas pendientes. */
  localDatabase: string;
  /** Clave de la sesión de Supabase en sessionStorage. null = la clave predeterminada de Supabase. */
  authStorageKey: string | null;
  themeColor: string;
  brand: { name: string; logo: string; rif: string; location: string };
};

export const branches: Record<BranchId, Branch> = {
  farmaworld: {
    id: "farmaworld",
    label: "FarmaWorld",
    schema: "public",
    localDatabase: "FarmaciaLaGrita",
    authStorageKey: null,
    themeColor: "#0b2a8a",
    brand: { name: "FarmaWorld San Gerardo C.A.", logo: "/farmaworld-logo.jpeg", rif: "J-41151592-2", location: "La Grita, Táchira" },
  },
  lagrita: {
    id: "lagrita",
    label: "Farmacia Jauregui",
    schema: "lagrita",
    localDatabase: "Sucursal-FarmaciaLaGrita",
    authStorageKey: "sb-lagrita-auth-token",
    themeColor: "#206733",
    brand: { name: "Farmacia Jauregui", logo: "/jauregui-logo.jpeg", rif: "V-09128020-1", location: "La Grita, Táchira" },
  },
};

export const isBranchId = (value: unknown): value is BranchId => branchIds.includes(value as BranchId);
