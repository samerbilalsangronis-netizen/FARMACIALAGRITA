import type { Metadata, Viewport } from "next";
import "./styles.css";
import { themeBootScript } from "@/lib/brand";

export const metadata: Metadata = {
  title: "FarmaWorld · Farmacia Jauregui",
  description: "Control de ventas, inventario y operación durante apagones.",
  robots: { index: false, follow: false },
  manifest: "/manifest.webmanifest",
  appleWebApp: { capable: true, statusBarStyle: "default", title: "Farmacias" },
  icons: { icon: "/icon-192.png", apple: "/icon-192.png" },
};
export const viewport: Viewport = { themeColor: "#0b2a8a", width: "device-width", initialScale: 1 };

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="es-VE" suppressHydrationWarning><head><script dangerouslySetInnerHTML={{ __html: themeBootScript }} /></head><body>{children}</body></html>;
}
