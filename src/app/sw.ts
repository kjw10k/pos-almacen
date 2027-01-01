import { defaultCache } from "@serwist/next/worker";
import type { PrecacheEntry, SerwistGlobalConfig } from "serwist";
import { NetworkFirst, NetworkOnly, Serwist } from "serwist";

declare global {
  interface WorkerGlobalScope extends SerwistGlobalConfig {
    __SW_MANIFEST: (PrecacheEntry | string)[] | undefined;
  }
}

declare const self: ServiceWorkerGlobalScope;

const serwist = new Serwist({
  precacheEntries: self.__SW_MANIFEST,
  skipWaiting: true,
  clientsClaim: true,
  navigationPreload: true,
  runtimeCaching: [
    // Endpoints de sincronización, salud, portada, login, admin y captura móvil QR NUNCA deben devolverse desde caché
    {
      matcher: ({ url }) =>
        url.pathname === "/" ||
        url.pathname.startsWith("/api/") ||
        url.pathname.startsWith("/subir-factura/") ||
        url.pathname.startsWith("/login") ||
        url.pathname.startsWith("/admin"),
      handler: new NetworkOnly(),
    },
    // Navegación del App Shell (/caja, /inventario, /ventas): red primero con fallback offline a caché
    {
      matcher: ({ request }) => request.mode === "navigate",
      handler: new NetworkFirst({
        cacheName: "pos-pages-shell-v3",
        networkTimeoutSeconds: 3,
        plugins: [
          {
            // Nunca cachear redirecciones al /login ni la propia pantalla de acceso:
            // evita que /caja offline muestre el login por haberse guardado sin sesión.
            cacheWillUpdate: async ({ response }) => {
              if (
                response.type === "opaqueredirect" ||
                response.redirected ||
                response.url.includes("/login")
              ) {
                return null;
              }
              return response;
            },
          },
        ],
      }),
    },
    ...defaultCache,
  ],
});

serwist.addEventListeners();
