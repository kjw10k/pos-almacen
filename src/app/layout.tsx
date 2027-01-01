import type { Metadata, Viewport } from "next";
import { Plus_Jakarta_Sans } from "next/font/google";
import { StoreConfigProvider } from "@/components/store-config-provider";
import { SyncStatusBar } from "@/components/sync-status-bar";
import "./globals.css";

const jakarta = Plus_Jakarta_Sans({
  subsets: ["latin"],
  display: "swap",
  variable: "--font-jakarta",
});

const storeName = process.env.NEXT_PUBLIC_STORE_NAME?.trim() || "Mi Almacén";

export const metadata: Metadata = {
  title: `${storeName} — POS Almacén Chile`,
  description:
    "Sistema Punto de Venta e Inventario Offline-First para almacenes en Chile (CLP e IVA 19%).",
  applicationName: "POS Almacén",
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: "POS Almacén",
  },
};

export const viewport: Viewport = {
  themeColor: "#1e293b",
  width: "device-width",
  initialScale: 1,
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="es-CL" className={jakarta.variable}>
      <body
        suppressHydrationWarning
        className="flex min-h-screen flex-col bg-canvas text-ink"
      >
        <StoreConfigProvider>
          <a href="#contenido" className="skip-link">
            Saltar al contenido
          </a>
          <SyncStatusBar />
          <main id="contenido" className="flex-1">
            {children}
          </main>
        </StoreConfigProvider>
      </body>
    </html>
  );
}
