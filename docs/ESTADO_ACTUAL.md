# Estado Actual y Traspaso Técnico — Rama `feat/multi-rubro-pos`

Este documento resume el estado exacto de la rama `feat/multi-rubro-pos` y el punto de partida para continuar el desarrollo con la **Fase 1** del plan maestro.

---

## 1. Estado Completado

* **Fase 0 cerrada** en `feat/multi-rubro-pos`:
  * **Seguridad QR (`df36b7c`):** `GET /api/invoices/qr-session/[token]` exige sesión activa de tienda (`getActiveStore()`) y filtra por `storeId` (`401` sin sesión, `404` si el token pertenece a otro local). El `POST` móvil permanece público y protegido por token UUID vigente de un solo uso.
  * **Higiene del repositorio (`d769f14`):** `archivos/` dejó de versionarse y fue agregado a `.gitignore`; `.env.example` fue actualizado con las variables vigentes; se incorporó `docs/PLAN_MULTI_RUBRO.md`.
  * **Línea base validada:** `npx tsc --noEmit` y `npm run build` en verde.
* **Hotfix de carrito persistente integrado desde `main` (`b699c7b`, merge `3f8c0fe`):**
  * Persistencia del carrito borrador de `/caja` en `localStorage` bajo la clave aislada por tienda `pos_draft_cart_${storeId}`.
  * Hidratación segura en `src/app/caja/page.tsx` con guardia `hasHydratedCart` (`useRef`), validación `try/catch` respetando productos a granel (`isBulk` y `lineTotalGrossOverride`) y enteros positivos para unidades.
  * Limpieza garantizada al completar una venta (`checkoutSaleOffline`), al vaciar manualmente el carrito y al cerrar sesión (`wipeLocalStoreDataOnLogout` en `src/lib/offline/db.ts`).

---

## 2. Plan Maestro

* **Documento de referencia obligatoria:** `docs/PLAN_MULTI_RUBRO.md`.
* **Enfoque:** Arquitectura SaaS modular y extensible multi-rubro sobre un único código base, operando inicialmente con el único rubro **`almacen`** (sus 9 módulos reales activos por defecto) y dejando contratos/puntos de extensión listos para futuros rubros sin reescribir Caja, Inventario ni el motor Offline-First (`Dexie.js`).
* **Reglas de dominio y stack:** Consultar también `.agents/skills/pos-chile/SKILL.md` (montos enteros CLP, IVA 19%, transacciones atómicas en Neon, Offline-First idempotente).

---

## 3. Base de Datos de Pruebas y Variables de Entorno

* **Rama Neon de desarrollo:** `dev-multi-rubro` (usar exclusivamente esta rama para pruebas locales y de migración; nunca apuntar contra producción).
* **Configuración local:** Copiar `.env.example` a `.env.local` (archivo ignorado por Git) y completar los valores correspondientes a la rama `dev-multi-rubro`:
  * `DATABASE_URL` — Conexión pooled (`-pooler`) de Neon Postgres para tráfico de la app web y sincronización.
  * `DATABASE_URL_UNPOOLED` — Conexión directa (sin `-pooler`) de Neon Postgres para migraciones SQL/DDL y scripts.
  * `GEMINI_API_KEY` — Clave de API de Google Gemini para lector de facturas y herramientas IA de catálogo.
  * `MASTER_ADMIN_PASSWORD` — Contraseña del panel maestro `/admin/tiendas`.
  * `SESSION_SECRET` — Secreto aleatorio fuerte (32+ bytes hex) para firmar sesiones HTTP-only.
  * `NEXT_PUBLIC_STORE_NAME` — *(Opcional)* Nombre visible por defecto del almacén.

> **Seguridad:** Nunca commitear `.env.local`, backups `.env*` ni credenciales reales en código o documentación.

---

## 4. Próximo Paso Exacto — Fase 1 (Dividida en 1A y 1B)

El objetivo de la Fase 1 es modularizar `/caja` e `/inventario` sin regresiones funcionales y aplicar `next/dynamic` (`ssr: false`) con manejo seguro de errores de chunk.

### Fase 1A — Caja (`/caja` → `src/features/pos/`) y `LazyModalErrorBoundary`
1. Implementar un `LazyModalErrorBoundary` reutilizable que capture fallos `ChunkLoadError` al abrir modales dinámicos sin desmontar `/caja` ni perder el carrito activo.
2. Cargar `src/components/mercadopago-point-modal.tsx` mediante `next/dynamic` (`ssr: false`) envuelto en `LazyModalErrorBoundary`.
3. Modularizar `src/app/caja/page.tsx` extrayendo el motor hacia `src/features/pos/`:
   * `usePosCart`: gestión de líneas, enteros CLP, productos a granel (`isBulk` + `lineTotalGrossOverride`) y **conservación íntegra de la persistencia `pos_draft_cart_${storeId}` en `localStorage` con guardia `hasHydratedCart`, validación `try/catch` y limpieza al vaciar/cobrar**.
   * `usePosQuickRestock`: reposición rápida sin stock (online y offline).
   * `useMercadoPagoPoint`: cobro Point, toggle PDV/Manual y auto-reconexión a `PDV` al recuperar internet.
   * `usePosCheckout`: IVA 19%, efectivo/vuelto, tarjeta, pago mixto, fiados (incluyendo cliente rápido offline), `checkoutSaleOffline`, ticket térmico y modal post-venta.
   * `usePosCatalogSearch` y `usePosKeyboardShortcuts`.
4. Mover la vista actual a `src/features/pos/views/AlmacenPosView.tsx`, exponer `POS_VIEW_REGISTRY` (`{ "scanner-list": AlmacenPosView }`) y reducir `src/app/caja/page.tsx` a un contenedor/dispatcher liviano (`< 150` líneas).
5. Validar Fase 1A con `npx tsc --noEmit` y `npm run build` antes de commitear y pasar a 1B.

### Fase 1B — Inventario (`/inventario` → `src/features/inventory/`) y 4 Modales Dinámicos
1. Cargar mediante `next/dynamic` (`ssr: false`) + `LazyModalErrorBoundary` los 4 modales pesados de Inventario:
   * `src/components/invoice-scanner-modal.tsx`
   * `src/components/import-catalog-modal.tsx`
   * `src/components/standardize-names-modal.tsx`
   * `src/components/bulk-price-modal.tsx`
2. Implementar **preload no bloqueante en idle** (`requestIdleCallback` con fallback `setTimeout`) de `src/components/invoice-scanner-modal.tsx` en `/inventario` para asegurar disponibilidad offline del flujo *"Encolar Factura"* (`posDb.queuedInvoices`).
3. Modularizar `src/app/inventario/page.tsx` hacia `src/features/inventory/`:
   * `useInventoryData`, `useProductForm` (manteniendo `createProductAction`, `PATCH /api/products/[id]` y asegurando envío de `department` en `createProductOffline`), `InventoryToolbar`, `InventoryTable`, `PerishablesQuickPriceTable` y `ProductFormModal`.
   * Incluir el slot extensible `VerticalProductFields` dentro de `ProductFormModal` (renderizando `null` por defecto para `almacen`).
4. Reducir `src/app/inventario/page.tsx` a `< 150` líneas sin romper contratos de `src/actions/inventory.ts` ni `PATCH /api/products/[id]`.
5. Validar Fase 1B con `npx tsc --noEmit` y `npm run build` antes de commitear.

---

## 5. Reglas Estrictas de Trabajo

1. **Rama obligatoria:** Trabajar siempre sobre `feat/multi-rubro-pos`. **NO** hacer merge ni push a `main`.
2. **Migraciones SQL:** **PROHIBIDO** ejecutar `drizzle-kit generate` a ciegas (los snapshots en `drizzle/meta/` están desfasados respecto a `0011`–`0014`). Toda migración futura (`0015+`) debe escribirse como SQL aditivo idempotente y aplicarse sobre `DATABASE_URL_UNPOOLED`.
3. **Endpoint Mercado Pago:** **NO** eliminar `src/app/api/mercadopago/order/route.ts` (lo consume `src/components/mercadopago-point-modal.tsx`).
4. **Higiene Git:** Evitar `git add .` / `git add -A`; agregar archivos de forma explícita y verificar siempre `git status` antes de commitear.
5. **Validación obligatoria por bloque:** Ejecutar `npx tsc --noEmit` y `npm run build` (0 errores) al cierre de cada subfase antes de cada commit.
