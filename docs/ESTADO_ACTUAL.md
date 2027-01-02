# Estado Actual y Traspaso Técnico — Rama `feat/multi-rubro-pos`

Este documento resume el estado exacto de la rama `feat/multi-rubro-pos` al cierre de la **Fase 2** (incluyendo Producto Común clasificado y devoluciones de garantías offline-first) y los pasos siguientes para **Fase 3 (QA + Despliegue)** y **Fase 4 (RLS Zero-Downtime)**.

---

## 1. Estado Completado en `feat/multi-rubro-pos`

* **Fase 0 cerrada (`df36b7c`, `d769f14`, `f65a18b`) + Hotfix carrito persistente (`3f8c0fe`):**
  * Seguridad QR en `GET /api/invoices/qr-session/[token]` (`401`/`404` por `storeId`), limpieza de `archivos/`, `.env.example` actualizado y `docs/PLAN_MULTI_RUBRO.md`.
  * Persistencia del carrito borrador de `/caja` en `localStorage` bajo `pos_draft_cart_${storeId}`.
* **Fase 1A cerrada (`55ae6ec`):**
  * Modularización de `src/app/caja/page.tsx` → `src/features/pos/` (`usePosCart`, `usePosCatalogSearch`, `usePosCheckout`, `usePosQuickRestock`, `useMercadoPagoPoint`, `usePosKeyboardShortcuts`, `usePosEngine`, `AlmacenPosView`, `POS_VIEW_REGISTRY`).
  * `LazyModalErrorBoundary` y carga dinámica (`next/dynamic`, `ssr: false`) de `MercadoPagoPointModal`.
* **Fase 1B cerrada (`d1911ec`):**
  * Modularización de `src/app/inventario/page.tsx` → `src/features/inventory/` (`useInventoryData`, `useProductForm`, `InventoryToolbar`, `InventoryTable`, `PerishablesQuickPriceTable`, `ProductFormModal`, `VerticalProductFields`, `InventoryUtilityModals`, `InventoryDynamicModals`).
  * 4 modales pesados de Inventario cargados con `next/dynamic` + preload en *idle* para disponibilidad offline.
  * Corrección de hidratación SSR en `SyncStatusBar`, visualización de productos a granel en `/ventas` y soporte 100% offline en `/estadisticas` (caché pasivo Opción B + `src/lib/offline/local-analytics.ts`).
* **Fase 2A cerrada (`0ceebde`):**
  * Registro de rubros y resolución determinista en `src/config/verticals.ts` (`almacen` con 9 módulos reales).
  * Migración aditiva `drizzle/0015_store_verticals_and_features.sql` (`stores.business_type`, `feature_overrides`, `ui_overrides`, `module_configs`, `products.metadata`, `sales.metadata`).
  * Guards server-side `requireTenant()` y `requireFeature()` (`403 MODULE_DISABLED`) en `src/lib/tenant.ts`, aplicados en APIs y Server Actions opcionales.
  * Propagación completa de `storeConfig` y `metadata` en servidor y validaciones Zod.
* **Fase 2B cerrada (`621aee6`):**
  * `<StoreConfigProvider>`, `useStoreConfig()`, `<FeatureGate>` e inyección de CSS variables SSR-safe en `src/app/layout.tsx`.
  * Gating dinámico en `SyncStatusBar`, `/caja`, `/inventario`, `/configuracion`, `/fiados` y `/estadisticas`.
  * Panel Maestro `/admin/tiendas` actualizado con selector de rubro, margen base y toggles individuales para los 9 módulos.
  * Respaldo local automático en IndexedDB al cerrar sesión con operaciones pendientes (con aviso en `/login`), manejo explícito `HTTP 403` en `sync-engine.ts` y bump de caché del shell a `pos-pages-shell-v3`.
  * Importador Excel/CSV dividido en **Directo / Offline (sin IA)** (siempre disponible, encola en `inventoryOutbox`) y **Asistido con IA (Online)**.
  * Helper `generateUUID()` (`src/lib/uuid.ts`) compatible con contextos HTTP en red local (LAN) y contrato multi-rubro en 4 pasos en `.agents/skills/pos-chile/SKILL.md`.
* **Extensión POS pre-Fase 3 (`a7bb300` + separación `F3` y pulido UI):**
  * Clasificación contable limpia en `sale_items` (`CATALOG`, `AD_HOC`, `DEPOSIT`) con `product_id` y `unit_cost_net_snapshot` nullable (`drizzle/0016_common_sale_items.sql`, `src/lib/sale-item-types.ts`; sin `SERVICE` ni `commission_amount`).
  * **Módulo 10 — Producto Común y Envases (`commonProducts`, atajo `F2`):** modal rápido (`CommonProductModal`) con accesos rápidos de 1 clic (`Envase 1.5L`, `Envase 2L`, `Bolsa`), 2 tipos (`Producto vario` y `Envase`) y pestaña **Devolver garantía (Efectivo)**, activable/desactivable desde `/admin/tiendas` con gating en UI, `/configuracion` y backend (`403 MODULE_DISABLED`).
  * **Módulo 11 — Entradas y Salidas de Efectivo (`cashMovements`, atajo `F3`):** modal dedicado (`CashMovementModal`) para registrar ingresos o egresos directos de caja (`cash_in` / `cash_out`) con contexto/motivo y monto en CLP, sin afectar ventas ni ganancia, activable/desactivable desde `/admin/tiendas` con gating en UI y backend (`403 MODULE_DISABLED`).
  * Configuración de accesos rápidos por local en `/configuracion` (`QuickCommonItemsSettingsCard`, persistido en `stores.module_configs.quickCommonItems`, sincronizado offline).
  * Tabla independiente `cash_movements` (`drizzle/0017_cash_movements_deposit_returns.sql`, tipos `deposit_return`, `cash_in`, `cash_out`), endpoint idempotente `POST /api/sync/cash-movements`, Dexie `version(5)` aditiva (`cashMovementsOutbox`) y `pushPendingCashMovementsFIFO()` en `sync-engine.ts`.
  * `/ventas`: diseño balanceado en 2 filas (3 tarjetas tributarias compactas arriba + panel horizontal de **Cuadratura de Caja** abajo con `efectivo ventas + abonos fiados + entradas F3 - salidas F3 - devoluciones F2`) y listado unificado de **Movimientos de Efectivo y Devoluciones**.
  * `/estadisticas` (online y offline): estado vacío limpio (*"No hay datos disponibles para este período"*), separación de **Ventas de Mercadería**, **Ganancia Estimada** real y sección **Otros Movimientos de Caja** (Envases retornables + Entradas y Salidas de Efectivo).
  * Atajos de Caja actualizados: `F1` buscar, `F2` producto común / devolver garantía, `F3` entrada/salida de efectivo, `F4` cobrar (sin interferir con `Alt+F4`), `F12` libre.
  * Protección contra desbordamiento `INT4` en precios/cantidades comunes (frontend + Zod backend) y botón **Descartar venta** en conflictos no recuperables de `SyncStatusBar`.
  * Barra superior (`SyncStatusBar`) responsive para ventanas pequeñas, pantalla dividida, tablets y móviles.

---

## 2. Estado de Migraciones SQL en Neon Postgres

| Migración | Descripción | Rama `dev-multi-rubro` (`.env.local`) | Rama `production` |
| :--- | :--- | :---: | :---: |
| `drizzle/0015_store_verticals_and_features.sql` | Columnas multi-rubro en `stores` y `metadata` en `products`/`sales` | Aplicada (tras reset limpio) | Pendiente (Fase 3) |
| `drizzle/0016_common_sale_items.sql` | `product_id`/`unit_cost_net_snapshot` nullable e `item_type` (`CATALOG`, `AD_HOC`, `DEPOSIT`) en `sale_items` | Aplicada (tras reset limpio) | Pendiente (Fase 3) |
| `drizzle/0017_cash_movements_deposit_returns.sql` | Tabla `cash_movements` para devoluciones de garantías (`deposit_return`) y entradas/salidas de efectivo (`cash_in`/`cash_out`) | Aplicada (tras reset limpio) | Pendiente (Fase 3) |

> Todas las migraciones (`0015`–`0017`) son 100% aditivas e idempotentes y deben ejecutarse sobre `DATABASE_URL_UNPOOLED`.

---

## 3. Próximos Pasos Exactos

### Fase 3 — QA Multi-Almacén, Preview y Despliegue Seguro a Producción
1. **QA comparativo en entorno Preview (Vercel conectado a Neon `dev-multi-rubro`):**
   * **Almacén A (Completo):** los 11 módulos activos → validar Caja (`F1`/`F2`/`F3`/`F4`), Producto Común + Devolución de garantías, Entradas/Salidas de efectivo, Inventario, Importar CSV (offline/online), Ventas, Estadísticas, Fiados y Point.
   * **Almacén B (Simplificado):** módulos desactivados desde `/admin/tiendas` (incluyendo `commonProducts` y `cashMovements`) y otro color → validar ocultamiento en UI, redirección de `/fiados` y `/estadisticas`, `403 MODULE_DISABLED` en API, persistencia offline y respaldo automático en logout.
2. **Prueba de upgrade Dexie (`v4 → v5`) en build de producción (`npm run build && npm run start`):**
   * Verificar ausencia total de `VersionError` y sincronización íntegra de colas previas (`salesOutbox`, `inventoryOutbox`, `cashMovementsOutbox`).
3. **Salida controlada a Producción:**
   * Crear snapshot/respaldo en Neon **`production`**.
   * Aplicar en orden `0015` → `0016` → `0017` contra `DATABASE_URL_UNPOOLED` de **`production`**.
   * Abrir PR `feat/multi-rubro-pos` → `main`, hacer merge y verificar post-deploy.

### Fase 4 — Endurecimiento PostgreSQL RLS Zero-Downtime *(PR aislado posterior)*
1. **Expansión compatible (`0018a`):** agregar `store_id` + backfill + índices a `sale_items` y `supplier_invoice_items`. *(Nota: `cash_movements` ya incluye `store_id` desde `0017`).*
2. **Código compatible (`withTenantContext` + separación admin):**
   * Escribir `store_id` en `sale_items` y `supplier_invoice_items`.
   * Ejecutar consultas autenticadas dentro de una transacción con `set_config('app.current_store_id', storeId, true)`.
   * Aislar `/api/admin/**` en `src/db/admin.ts` (`adminDb`) y resolver `login` / `qr-session POST` con funciones SQL `SECURITY DEFINER`.
3. **Contracción + RLS (`0018b`):**
   * Backfill delta + `NOT NULL` + FK en `sale_items` y `supplier_invoice_items`.
   * Crear rol `pos_app_user` (`NOBYPASSRLS`) con privilegios por columna en `stores` (considerar `module_configs` o acción acotada para `quickCommonItems`) y activar `ENABLE` + `FORCE ROW LEVEL SECURITY` en las **13 tablas con `store_id`** (`products`, `sales`, `sale_items`, `stock_movements`, `supplier_invoices`, `supplier_invoice_items`, `invoice_upload_sessions`, `supplier_product_aliases`, `inventory_sync_mutations`, `invoice_ai_scans`, `credit_customers`, `credit_transactions`, `cash_movements`) + `stores`.
4. *(Opcional)* Modularización interna de `src/components/invoice-scanner-modal.tsx` y `src/components/import-catalog-modal.tsx`.

---

## 4. Reglas Estrictas de Trabajo

1. **Rama obligatoria:** Trabajar siempre sobre `feat/multi-rubro-pos` (y rama nueva para Fase 4). **NO** hacer merge ni push directo a `main` sin completar Fase 3.
2. **Migraciones SQL:** **PROHIBIDO** ejecutar `drizzle-kit generate` a ciegas (los snapshots en `drizzle/meta/` están desfasados respecto a `0011`–`0017`). Toda migración futura (`0018a+`) debe escribirse como SQL aditivo idempotente y aplicarse sobre `DATABASE_URL_UNPOOLED`.
3. **Endpoint Mercado Pago:** **NO** eliminar `src/app/api/mercadopago/order/route.ts` (lo consume `src/components/mercadopago-point-modal.tsx`).
4. **Higiene Git:** Evitar `git add .` / `git add -A`; agregar archivos de forma explícita y verificar siempre `git status` antes de commitear.
5. **Validación obligatoria por bloque:** Ejecutar `npx tsc --noEmit` y `npm run build` (0 errores) antes de cada commit.
