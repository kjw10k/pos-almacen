import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  const storeName = process.env.NEXT_PUBLIC_STORE_NAME?.trim() || "Mi Almacén";

  return {
    name: `${storeName} — POS Almacén Chile`,
    short_name: "POS Almacén",
    description:
      "Punto de Venta e Inventario Offline-First para almacenes en Chile (CLP e IVA 19%).",
    start_url: "/caja",
    scope: "/",
    display: "standalone",
    orientation: "landscape",
    background_color: "#0f172a",
    theme_color: "#0f172a",
    lang: "es-CL",
    icons: [
      {
        src: "/icons/icon-192.png",
        sizes: "192x192",
        type: "image/png",
        purpose: "any",
      },
      {
        src: "/icons/icon-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
    ],
  };
}
