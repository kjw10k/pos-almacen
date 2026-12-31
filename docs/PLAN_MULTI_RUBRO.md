# Plan Definitivo de Implementación: Arquitectura Modular, Extensible Multi-Rubro y Seguridad Multi-Tenant (`pos-almacen`)

Este documento constituye la hoja de ruta técnica aprobada para evolucionar `pos-almacen` (Next.js 15 App Router + TypeScript estricto + Tailwind CSS v4 + Drizzle ORM + Neon Postgres + PWA Offline-First con Dexie.js y Serwist) hacia una **plataforma SaaS Modular y preparada para múltiples rubros**, operando inicialmente con el rubro **`almacen`** al 100% y dejando los puntos de extensión listos para enchufar futuros rubros sin reescribir el núcleo ni romper la operación offline ni las tiendas en producción.

---

## 1. Objetivo General

Evolucionar el sistema sobre **un único código base**, permitiendo:
1. **Personalización real entre almacenes en producción:** Que distintos locales del rubro `almacen` compartan el motor POS base con identidad visual propia (logo, colores con contraste WCAG), parámetros por módulo y activación/desactivación granular de cualquiera de los 9 módulos existentes desde `/admin/tiendas`.
2. **Núcleo desacoplado y extensible a futuros rubros (*Multi-Rubro Ready*):** Dejar contratos tipados (`VerticalPreset`, `VERTICAL_PRESETS`, `POS_VIEW_REGISTRY`, slot `VerticalProductFields` y columnas `metadata jsonb`) para que incorporar un nuevo rubro en el futuro consista en registrar un preset y sus componentes específicos, sin migraciones destructivas ni reescrituras en Caja, Inventario o el motor Offline-First (`< 20 ms` sobre IndexedDB).
3. **Defensa en profundidad Multi-Tenant:** Combinar validación estricta de sesión y módulos en aplicación (`HTTP 403 MODULE_DISABLED`) con una fase posterior, aislada y sin caída (*Expand-and-Contract*) de endurecimiento **Row-Level Security (RLS)** en Neon Postgres.

---

## 2. Arquitectura Aprobada (5 Pilares)

### 2.1 Capa 1 — Contrato de Verticales y Presets Tipados (`src/config/verticals.ts`)
Fuente de verdad estática, isomórfica (ejecutable tanto en servidor como en cliente offline) y validada con Zod:
* **`BusinessType` y `VERTICAL_PRESETS`:**
  * Interfaz genérica `VerticalPreset` (`id`, `label`, `description`, `posLayout`, `defaultFeatures`, `defaultModuleConfigs`, `labels`, `defaultDepartments`, `defaultTheme`, `productMetadataSchema`, `saleMetadataSchema`).
  * Registro extensible `VERTICAL_PRESETS`, inicializado únicamente con **`'almacen'`**.
  * Resolución defensiva: si `stores.business_type` contiene un identificador aún no registrado en el bundle actual (ej. durante un rollback), `resolveStoreConfig()` cae de forma segura a `VERTICAL_PRESETS.almacen` registrando una advertencia sin bloquear la caja.
* **`PosLayout`:** Tipo extensible inicializado con `'scanner-list'` (flujo optimizado para lector láser/USB y teclado rápido de almacén).
* **`StoreFeatureFlags` (únicamente los 9 módulos reales existentes en el repositorio):**
  1. `fiados`: Cuaderno digital de clientes y medio de pago `credit` (`/fiados`, `/api/credit-customers/**`).
  2. `mercadoPagoPoint`: Cobro integrado con terminal Point Smart en modo PDV/Manual (`/api/mercadopago/**`).
  3. `aiInvoiceScanner`: Lectura OCR de facturas de proveedores con Gemini y subida móvil por QR (`/api/invoices/**`, `/subir-factura/[token]`).
  4. `aiCatalogTools`: Importador asistido Excel/CSV y estandarización IA de nombres (`/api/inventory/import-ai`, `/api/products/prepare-import`, `/api/products/standardize-names`).
  5. `bulkWeight`: Controles de venta y pesaje a granel por kilo o monto exacto en pesos (`is_bulk`).
  6. `perishablesQuickList`: Pestaña de edición rápida en planilla para perecibles y productos de stock ilimitado (`unlimited_stock`).
  7. `familyPriceAlerts`: Detector y nivelador en 1 clic de precios desfasados por familia (`family_group`).
  8. `analyticsAdvanced`: Panel de estadísticas, márgenes y horarios punta (`/estadisticas`, `/api/analytics`).
  9. `barcodeCamera`: Escáner de códigos EAN por cámara trasera y autocompletado Open Food Facts (`barcode-camera-scanner.tsx`, `/api/barcode-lookup/[barcode]`).
* **Defaults exactos e inmutables del preset `almacen`:**
  Para garantizar compatibilidad 100% hacia atrás tras aplicar `0015` (`business_type = 'almacen'`, `feature_overrides = '{}'`), `VERTICAL_PRESETS.almacen.defaultFeatures` declara explícitamente los **9 módulos reales en `true`**:
  ```ts
  defaultFeatures: {
    fiados: true,
    mercadoPagoPoint: true, // Habilita el módulo y MercadoPagoSettingsCard en /configuracion; los controles de cobro en Caja requieren además hasLinkedMpTerminal
    aiInvoiceScanner: true,
    aiCatalogTools: true,
    bulkWeight: true,
    perishablesQuickList: true,
    familyPriceAlerts: true,
    analyticsAdvanced: true,
    barcodeCamera: true,
  }
  ```
* **`StoreModuleConfigs` y fuente única de verdad para cuota mensual IA:**
  * `StoreModuleConfigs` define parámetros tipados por módulo validados con `safeParse` en Zod (cayendo al default seguro si una clave no es válida).
  * **Regla de no duplicidad:** `stores.monthly_invoice_limit` (migración `0009` + tabla `invoice_ai_scans`) se mantiene como la **única fuente de verdad** para el límite mensual de escaneos de facturas con Gemini. **Prohibido duplicar `monthlyInvoiceLimit` dentro de `stores.module_configs`**; `module_configs` queda reservado exclusivamente para parámetros modulares nuevos que no posean columna propia en `stores`.
* **`StoreLabels` y `defaultDepartments`:** Diccionario de vocabulario UI (`storeSingular`, `productSingular`, `productPlural`, `posTitle`, etc.) y lista de departamentos sugeridos por vertical (los 10 departamentos base actuales quedan encapsulados dentro del preset `almacen` en lugar de estar cableados en la vista de Inventario).
* **`StoreTheme`:** Colores resueltos con cálculo automático de contraste accesible YIQ (`primaryColor`, `primaryFg`, `accentColor`, `accentFg`).
* **`resolveStoreConfig(store)`:** Función pura determinista que fusiona `VERTICAL_PRESETS[businessType]` + `feature_overrides` + `ui_overrides` + `module_configs` en un objeto `ResolvedStoreConfig` sin `JOIN`s adicionales en base de datos.

### 2.2 Capa 2 — Overrides por Tienda y Extensibilidad JSONB en Base de Datos (`0015`)
Dado que `getActiveStore()` (`src/db/store.ts`) ya consulta la fila activa de `stores` en cada request autenticado, la configuración por local reside en `stores` (0 queries adicionales por request):
* **En `stores` (4 columnas nuevas confirmadas):**
  1. `business_type text NOT NULL DEFAULT 'almacen'` con validación de formato slug (`CHECK ("business_type" ~ '^[a-z0-9_-]{2,32}$')`), evitando migraciones `ALTER TABLE` cuando se registren nuevos rubros en código.
  2. `feature_overrides jsonb NOT NULL DEFAULT '{}'::jsonb`
  3. `ui_overrides jsonb NOT NULL DEFAULT '{}'::jsonb`
  4. `module_configs jsonb NOT NULL DEFAULT '{}'::jsonb`
* **En `products` y `sales` (bolsillo tipado de extensión para atributos ligeros):**
  * `products.metadata jsonb NOT NULL DEFAULT '{}'::jsonb`
  * `sales.metadata jsonb NOT NULL DEFAULT '{}'::jsonb`

### 2.3 Capa 3 — Puntos de Extensión en UI + Lazy Loading Seguro (`next/dynamic`)
* **Motor POS desacoplado (`src/features/pos/`):** Hooks compartidos para carrito, validación CLP/IVA 19%, cobro atómico en Dexie (`checkoutSaleOffline`), pagos mixtos, Mercado Pago Point (con auto-reconexión PDV), fiados, reposición rápida sin stock y ticket térmico.
* **Registro extensible de vistas de Caja (`POS_VIEW_REGISTRY`):** Mapa tipado `Record<PosLayout, ComponentType<PosViewProps>>` que inicialmente registra `'scanner-list': AlmacenPosView`. `src/app/caja/page.tsx` actúa como dispatcher limpio (`POS_VIEW_REGISTRY[storeConfig.posLayout] ?? AlmacenPosView`).
* **Slot extensible en Inventario (`VerticalProductFields`):** Punto de extensión limpio dentro de `ProductFormModal` que recibe `{ businessType, metadata, onChangeMetadata, disabled }` y renderiza `null` por defecto para `'almacen'`, dejando preparado el formulario para que futuros rubros inyecten campos propios sobre `product.metadata` sin tocar el formulario base.
* **Carga diferida segura (`next/dynamic`, `ssr: false`) de los 5 modales pesados:** ~317 KB de código fuente cargados bajo demanda, protegidos con `LazyModalErrorBoundary` contra `ChunkLoadError` (*version skew* bajo `skipWaiting: true`) y preload en idle para `invoice-scanner-modal.tsx` (único modal con operación offline para encolar facturas).

### 2.4 Capa 4 — Guards Server-Side Uniformes (`403 MODULE_DISABLED`)
* `requireTenant()` resuelve la tienda activa desde la cookie firmada `pos_store_session` y calcula `storeConfig = resolveStoreConfig(store)`. Jamás se acepta un `storeId` enviado desde el cliente.
* `requireFeature(tenant, featureKey)` protege Route Handlers y Server Actions de cualquiera de los 9 módulos opcionales respondiendo `HTTP 403 { error: "MODULE_DISABLED", module: featureKey }`.
* **Sin consultas SQL en `src/middleware.ts`** (permanece liviano en Edge Runtime validando únicamente la firma HMAC de la cookie).

### 2.5 Capa 5 — Endurecimiento PostgreSQL RLS Zero-Downtime en Fase Aislada (`0016a` / `0016b`)
* Tras estabilizar `0015` en producción, un ciclo aislado en 3 pasos (*Expand-and-Contract*: `0016a` → deploy de código → `0016b` + cambio de rol) habilita `ENABLE` + `FORCE ROW LEVEL SECURITY` con rol restringido `pos_app_user` (`NOBYPASSRLS`), privilegios `UPDATE` por columna sobre `stores`, contexto en una sola transacción (`withTenantContext`), 2 funciones `SECURITY DEFINER` para Login/QR móvil y un pool aislado `adminDb` para `/api/admin/**` (sin cláusulas `app.rls_bypass` abiertas a `pos_app_user`).

---

## 3. Reglas de Seguridad y Restricciones contra el Código Real (7 Correcciones Auditadas)

1. **Sin `DomainEvents` en memoria ni `POST /api/sales` ficticio:** `src/app/api/sales/route.ts` implementa únicamente `GET` (historial). Todo cobro ocurre primero en IndexedDB (`checkoutSaleOffline()` en `src/lib/offline/db.ts`) y sincroniza por cola FIFO hacia `POST /api/sync/sales` dentro de una sola transacción SQL ordenada por `product_id ASC`. No introducir Event Bus en Serverless ni `PaymentFactory` multipolimórfica en servidor.
2. **Driver `pg.Pool` y `DATABASE_URL_UNPOOLED` existentes:** `src/db/index.ts` ya utiliza `Pool` de `pg` (`drizzle-orm/node-postgres`), compatible con transacciones multi-sentencia y `set_config(..., true)`. Conservar el nombre estándar `DATABASE_URL_UNPOOLED` en todo el proyecto.
3. **Prohibido ejecutar `drizzle-kit generate` a ciegas:** Los snapshots en `drizzle/meta/` (`0008`–`0010_snapshot.json`) están estancados en el esquema `0007` y `0011`–`0014` se aplicaron como SQL directo. Las migraciones `0015+` deben redactarse como **SQL aditivo 100% idempotente** (`IF NOT EXISTS` / bloques `DO $$`) y aplicarse sobre `DATABASE_URL_UNPOOLED`.
4. **Conservar `src/app/api/mercadopago/order/route.ts`:** Es invocado directamente por `src/components/mercadopago-point-modal.tsx` (`fetch("/api/mercadopago/order")`). Mantener el re-export evita errores `404` en cobros Point y en clientes PWA cacheados.
5. **Propagación completa de `storeConfig` (5 salidas) y `metadata` (8 puntos):**
   * **Salidas de `store`:** `GET /api/sync/catalog` *(crítico, se ejecuta cada 45s y actualiza `posDb.storeConfig`)*, `POST /api/auth/login`, `GET /api/auth/session`, `serializeStore` en `src/actions/store.ts` y `/api/admin/stores` + `/api/admin/stores/[id]`.
   * **Tubería de `products.metadata` y `sales.metadata`:** `src/lib/offline/db.ts` (`LocalProduct`, `createProductOffline`, `updateProductOffline`, `checkoutSaleOffline`), `src/lib/offline/sync-engine.ts` (`remapTempProductIdInDexie`, `pushPendingSalesFIFO`, `needsSchemaBackfill`), `src/app/api/sync/catalog/route.ts`, `src/app/api/sync/inventory/route.ts`, `src/app/api/products/[id]/route.ts` (`PATCH` usado al editar online), `src/actions/inventory.ts` (preservando `metadata` en `importCatalogProductsAction`), `src/app/api/sync/sales/route.ts`, `src/app/api/sales/route.ts` y `src/lib/validations.ts`.
6. **Desactivar `bulkWeight` o `perishablesQuickList` no debe bloquear productos históricos:** Si un almacén apaga esos controles en UI pero ya posee productos activos con `unlimited_stock = true` o `is_bulk = true`, el motor de cobro y `/api/sync/sales` deben seguir respetando las propiedades de la fila existente para no provocar `409 INSUFFICIENT_STOCK`.
7. **Higiene de tamaño en `metadata jsonb`:** Validar en Zod que `products.metadata` y `sales.metadata` solo admitan objetos JSON planos livianos (ej. `< 4 KB`, prohibiendo strings `data:...` Base64 o binarios incrustados) para mantener instantáneos `GET /api/sync/catalog` y las lecturas reactivas de Dexie.

---

## 4. Fases de Ejecución

### Fase 0: Aislamiento, Seguridad QR e Higiene Técnica
1. **Doble rama de seguridad:**
   * Git: crear rama `feat/multi-rubro-pos` desde `main`.
   * Neon Postgres: crear rama `dev-multi-rubro` desde `production` **sin expiración automática** (evitando el `ttl: "7d"` de `neon.ts` desde consola Neon o MCP) y configurar `.env.local` contra esa rama.
2. **Primer commit de seguridad — Blindaje de `GET /api/invoices/qr-session/[token]`:**
   * En `src/app/api/invoices/qr-session/[token]/route.ts`: exigir sesión activa de tienda en `GET` mediante `getActiveStore()` y filtrar por `and(eq(invoiceUploadSessions.token, token), eq(invoiceUploadSessions.storeId, store.id))` (`401` sin sesión, `404` si pertenece a otro local).
   * Mantener público únicamente el `POST` móvil de carga de imagen (autorizado por token UUID vigente y de un solo uso).
3. **Higiene de repositorio:**
   * Conservar `src/app/api/mercadopago/order/route.ts`.
   * Ejecutar `git rm -r --cached archivos/` y añadir `archivos/` a `.gitignore` (manteniendo los archivos locales sin versionarlos).
   * Actualizar `.env.example` reemplazando `APP_ACCESS_PASSWORD` por la documentación de `DATABASE_URL`, `DATABASE_URL_UNPOOLED`, `GEMINI_API_KEY`, `MASTER_ADMIN_PASSWORD` y `SESSION_SECRET`.
4. **Línea base:** Verificar `npx tsc --noEmit` y `npm run build` en verde.

---

### Fase 1: Modularización (`caja` e `inventario`), `next/dynamic` Seguro y Contratos Extensibles
Objetivo: Descomponer `src/app/caja/page.tsx` (~115 KB) y `src/app/inventario/page.tsx` (~137 KB) sin alterar ninguna funcionalidad actual, reduciendo el JS inicial y dejando listos los puntos de extensión.

1. **Carga diferida segura (`next/dynamic`, `ssr: false`) de los 5 modales pesados:**
   * `src/components/invoice-scanner-modal.tsx` (~157 KB — **requiere soporte offline** para *"Encolar Factura"* en `posDb.queuedInvoices`), `src/components/import-catalog-modal.tsx` (~80 KB, solo online), `src/components/mercadopago-point-modal.tsx` (~28 KB, solo online), `src/components/standardize-names-modal.tsx` (~26 KB, solo online) y `src/components/bulk-price-modal.tsx` (~24 KB, solo online).
   * `@serwist/next` (`InjectManifest`) ya precachea automáticamente los chunks asíncronos `/_next/static/chunks/*.js` (< 2 MB) en `self.__SW_MANIFEST`, sin requerir `additionalPrecacheEntries` manuales.
   * **Blindaje obligatorio contra `ChunkLoadError` (por *version skew* bajo `skipWaiting: true` o corte de red durante la instalación inicial del SW):**
     1. Envolver los modales dinámicos en un `LazyModalErrorBoundary` que capture fallos de carga de chunk sin desmontar `/caja` ni `/inventario` (conservando el carrito en memoria intacto y ofreciendo acción segura de reintentar/actualizar).
     2. En `/inventario`, cuando `features.aiInvoiceScanner === true`, ejecutar un preload no bloqueante en idle (`requestIdleCallback` / `setTimeout` → `void import("@/components/invoice-scanner-modal")`) para garantizar que el flujo offline *"Encolar Factura"* quede residente en memoria ante cualquier corte de conexión posterior a un deploy.
2. **Modularización de Caja (`src/app/caja/page.tsx` → `src/features/pos/`):**
   * Extraer hooks del motor compartido:
     * `usePosCart`: líneas, subtotales enteros CLP, ajustes de cantidad y cálculo peso/monto para `isBulk`.
     * `usePosQuickRestock`: reposición rápida online/offline en mostrador cuando un producto está sin stock.
     * `useMercadoPagoPoint`: orquestación del modal Point, toggle PDV/Manual y **auto-reconexión a modo `PDV` al volver internet**.
     * `usePosCheckout`: cálculo IVA 19%, efectivo/vuelto, tarjeta, pago mixto, fiados (incluido cliente rápido offline), `checkoutSaleOffline`, impresión térmica y modal post-venta.
     * `usePosCatalogSearch` + `usePosKeyboardShortcuts({ scannerFirst: boolean })`: búsqueda local en Dexie, pitido Web Audio y atajos `F2`/`F12`/`+`/`-`/`Esc`.
   * Mover la UI actual a `src/features/pos/views/AlmacenPosView.tsx`, exponer `POS_VIEW_REGISTRY` (`{ 'scanner-list': AlmacenPosView }`) y reducir `src/app/caja/page.tsx` a un contenedor ligero (`< 150` líneas).
3. **Modularización de Inventario (`src/app/inventario/page.tsx` → `src/features/inventory/`):**
   * Extraer `useInventoryData`, `useProductForm` (soportando `createProductAction`, `PATCH /api/products/[id]` y corrigiendo el envío de `department` en `createProductOffline`), `InventoryToolbar`, `InventoryTable`, `PerishablesQuickPriceTable` y `ProductFormModal`.
   * Incluir en `ProductFormModal` el slot extensible `VerticalProductFields` (vacío por defecto para `almacen`).
   * Reducir `src/app/inventario/page.tsx` a `< 150` líneas sin alterar contratos de `src/actions/inventory.ts` ni `PATCH /api/products/[id]`.
4. **Validación:** Un commit por refactor validado con `npx tsc --noEmit` y `npm run build`.

---

### Fase 2: Motor Multi-Rubro/Modular (`0015`), Guards `403`, Dexie Seguro y UI Dinámica

1. **Contrato de verticales (`src/config/verticals.ts`):**
   * Implementar `VerticalPreset`, `VERTICAL_PRESETS` (con `'almacen'` como único preset inicial y sus 9 flags `defaultFeatures` explícitamente en `true`), `StoreFeatureFlags`, esquemas Zod (`moduleConfigsSchema` sin duplicar `monthlyInvoiceLimit`) y `resolveStoreConfig()`.
2. **Migración SQL aditiva `drizzle/0015_store_verticals_and_features.sql` + `src/db/schema.ts`:**
   ```sql
   -- 1. Configuración multi-rubro extensible y parámetros modulares por tienda
   ALTER TABLE "stores"
     ADD COLUMN IF NOT EXISTS "business_type" text NOT NULL DEFAULT 'almacen',
     ADD COLUMN IF NOT EXISTS "feature_overrides" jsonb NOT NULL DEFAULT '{}'::jsonb,
     ADD COLUMN IF NOT EXISTS "ui_overrides" jsonb NOT NULL DEFAULT '{}'::jsonb,
     ADD COLUMN IF NOT EXISTS "module_configs" jsonb NOT NULL DEFAULT '{}'::jsonb;

   DO $$
   BEGIN
     IF NOT EXISTS (
       SELECT 1 FROM pg_constraint WHERE conname = 'chk_stores_business_type'
     ) THEN
       ALTER TABLE "stores"
         ADD CONSTRAINT "chk_stores_business_type"
         CHECK ("business_type" ~ '^[a-z0-9_-]{2,32}$');
     END IF;
   END $$;

   -- 2. Bolsillo tipado de extensión en catálogo y ventas
   ALTER TABLE "products"
     ADD COLUMN IF NOT EXISTS "metadata" jsonb NOT NULL DEFAULT '{}'::jsonb;

   ALTER TABLE "sales"
     ADD COLUMN IF NOT EXISTS "metadata" jsonb NOT NULL DEFAULT '{}'::jsonb;
   ```
   * Compatibilidad 100% hacia atrás: toda tienda existente queda en `business_type = 'almacen'` con sus 9 módulos activos e intactos.
3. **Guards Server-Side (`src/lib/tenant.ts`):**
   * Implementar `requireTenant()` y `requireFeature(tenant, featureKey)` (`HTTP 403 { error: "MODULE_DISABLED", module: featureKey }`).
   * Aplicar guards en los Route Handlers y Server Actions de los módulos opcionales (`/api/credit-customers/**`, `/api/mercadopago/**`, `/api/invoices/**` incluyendo verificación de `aiInvoiceScanner` en el `POST` móvil QR, `/api/inventory/import-ai`, `/api/products/prepare-import`, `/api/products/standardize-names`, `/api/analytics`, `/api/barcode-lookup/[barcode]`).
   * Bloquear nuevas ventas `paymentMethod === 'credit'` en `/api/sync/sales` y omitir `creditCustomers` en `/api/sync/catalog` cuando `features.fiados === false`.
4. **Propagación completa en servidor:**
   * Exponer `businessType`, `featureOverrides`, `uiOverrides`, `moduleConfigs` y `storeConfig` resuelto en las 5 salidas de tienda (`/api/sync/catalog`, `/api/auth/login`, `/api/auth/session`, `src/actions/store.ts`, `/api/admin/stores*`).
   * Propagar `metadata` en los 8 puntos de `products`/`sales` y en `src/lib/validations.ts`.
5. **Dexie (`src/lib/offline/db.ts`), Cambio Seguro de Tienda y `sync-engine.ts`:**
   * **Requisito innegociable de upgrade:** Todo cambio en `src/lib/offline/db.ts` debe **preservar al 100% las ventas pendientes en `salesOutbox`, las mutaciones en `inventoryOutbox` y las facturas en `queuedInvoices`** de navegadores existentes, **sin provocar jamás `VersionError`**. Conservar intactas `this.version(1)` a `this.version(4)` y reutilizar `posDb.storeConfig` (`PK "id"`) + `posDb.syncMeta` (`ACTIVE_STORE`) sin alterar claves primarias ni upgrades destructivos, usando fallback defensivo `metadata ?? {}`.
   * **Política segura de cierre de sesión y cambio de tienda (`Dexie` + `localStorage`):**
     1. **Guarda anti-pérdida de colas offline en `handleLogout` (`SyncStatusBar`):** Antes de cerrar sesión, intentar un `runSyncCycle()` si hay conexión y contabilizar registros no sincronizados en `salesOutbox` (`pending` | `syncing` | `conflict`), `inventoryOutbox` (`pending` | `syncing` | `conflict`) y `queuedInvoices`.
        * **Si el total pendiente es `0`:** Ejecutar `wipeLocalStoreDataOnLogout()` (eliminando `pos_almacen_chile_${storeId}` y limpiando `pos_active_store_id`, `pos_last_store_branding` y `pos_last_store_config` en `localStorage`) + `POST /api/auth/logout`.
        * **Si el total pendiente es `> 0`:** **Bloquear el borrado automático** y mostrar un diálogo de advertencia detallando las operaciones pendientes, con opciones de *"Sincronizar primero"* / *"Cancelar"*, o *"Cambiar de local conservando respaldada la cola aislada de este almacén"* (limpiando únicamente la cookie de sesión y las claves activas de `localStorage`, manteniendo intacta `pos_almacen_chile_${storeA}` en disco para cuando Tienda A vuelva a iniciar sesión, sin fuga hacia Tienda B ya que esta opera sobre `pos_almacen_chile_${storeB}`).
     2. **Sobrescritura atómica en `/login` (`LoginPage`):** Al autenticar en `POST /api/auth/login`, sobrescribir inmediatamente `pos_active_store_id`, `pos_last_store_branding` y `pos_last_store_config` con los datos de la tienda recién autenticada (y borrar `pos_almacen_chile_guest` si existiera) antes de redirigir a `/caja`.
   * **En `src/lib/offline/sync-engine.ts`:**
     * Agregar `localProductsSample[0].metadata === undefined` en `needsSchemaBackfill` para backfillear `metadata` automáticamente una vez drenadas las colas locales.
     * Tratar explícitamente `HTTP 403` (`MODULE_DISABLED`) deteniendo reintentos infinitos y refrescando el snapshot de configuración de la tienda.
     * Omitir `/api/sync/unlimited-flags` cuando no existan productos locales con `unlimitedStock === true`.
6. **UI Dinámica (`StoreConfigProvider` + `FeatureGate`) y Panel `/admin/tiendas`:**
   * Montar `<StoreConfigProvider>` como Client Component en `src/app/layout.tsx` (preservando el App Shell estático offline en Serwist), exponiendo `useStoreConfig()`, `<FeatureGate feature="...">` y variables CSS (`--store-primary`, `--store-primary-fg`, `--store-accent`, `--store-accent-fg`).
   * Conectar los 9 feature flags reales y `storeConfig.labels` en: navegación superior (`SyncStatusBar`), opciones de pago y botón de cámara/Point en Caja, botones/pestañas/alertas de Inventario (`Factura IA`, `Importar Excel`, `Ordenar IA`, `Precios Granel / Perecibles`, `Alertas de familia`, toggles `Por Kilo`), tarjeta de Mercado Pago en `/configuracion`, y redirección a `/caja` en `/fiados` y `/estadisticas` si están inactivos.
   * Actualizar `src/app/admin/tiendas/page.tsx` para seleccionar vertical (desde `VERTICAL_PRESETS`), activar/desactivar individualmente los 9 módulos por tienda (`feature_overrides`), editar `module_configs` (sin duplicar la columna existente `monthly_invoice_limit`) y color de marca.
   * Subir `cacheName` en `src/app/sw.ts` de `"pos-pages-shell-v2"` a `"pos-pages-shell-v3"`.
7. **Guía de extensión en `.agents/skills/pos-chile/SKILL.md`:**
   * Añadir una sección dedicada que documente el **contrato exacto en 4 pasos para agregar un nuevo rubro en el futuro** (1° registrar `VerticalPreset` y schemas Zod de `metadata` en `src/config/verticals.ts`, 2° si requiere otro layout de caja, registrarlo en `POS_VIEW_REGISTRY`, 3° si requiere campos extra de catálogo, registrarlos en `VerticalProductFields`, y 4° crear tablas dedicadas con `store_id` solo cuando existan entidades relacionales complejas).

---

### Fase 3: QA Multi-Almacén, Preview y Despliegue Seguro de `0015`

1. **Pruebas comparativas reales entre dos configuraciones de `almacen`:**
   * **Almacén A (Completo / Tradicional):** Todos los módulos activos (`fiados`, `mercadoPagoPoint`, `aiInvoiceScanner`, `aiCatalogTools`, `bulkWeight`, `perishablesQuickList`, `familyPriceAlerts`, `analyticsAdvanced`, `barcodeCamera`). Verificar cero regresiones frente a producción actual.
   * **Almacén B (Simplificado / Personalizado):** Tema/color distinto y overrides con módulos desactivados (ej. `fiados: false`, `bulkWeight: false`, `perishablesQuickList: false`, `analyticsAdvanced: false`, `aiInvoiceScanner: false`). Verificar ocultamiento limpio en UI, redirección de rutas inactivas, bloqueo `403 MODULE_DISABLED` en API, guarda de logout con colas pendientes y persistencia del modo simplificado al cortar internet y recargar la PWA.
2. **Prueba de migración de IndexedDB en caliente:**
   * Con ventas pendientes en `salesOutbox` previas al cambio, abrir la versión nueva (`npm run build && npm run start`), comprobar ausencia total de `VersionError` y verificar sincronización exitosa hacia Neon `dev-multi-rubro`.
3. **Preview y Salida a Producción:**
   * PR `feat/multi-rubro-pos` → `main` probado en entorno Preview conectado a la rama Neon `dev-multi-rubro`.
   * Despliegue a producción: Snapshot de respaldo en Neon → ejecución de `0015_store_verticals_and_features.sql` vía `DATABASE_URL_UNPOOLED` → merge a `main` y verificación post-deploy.

---

### Fase 4: Endurecimiento PostgreSQL RLS Zero-Downtime (*Expand-and-Contract* `0016a`/`0016b`) y Limpieza Opcional (PR Aislado)

1. **Paso 1 — Expansión compatible (`drizzle/0016a_expand_child_store_id.sql` sobre `DATABASE_URL_UNPOOLED`):**
   * `ALTER TABLE sale_items ADD COLUMN IF NOT EXISTS store_id uuid;`
   * `ALTER TABLE supplier_invoice_items ADD COLUMN IF NOT EXISTS store_id uuid;`
   * Backfill inicial mediante `UPDATE ... FROM sales` (`s.id = sale_items.sale_id`) y `UPDATE ... FROM supplier_invoices` (`si.id = supplier_invoice_items.invoice_id`).
   * Crear índices compuestos `(store_id, sale_id)` en `sale_items` y `(store_id, invoice_id)` en `supplier_invoice_items`.
   * *(Sin `NOT NULL` ni RLS todavía: el deployment actual en producción sigue operando con normalidad).*
2. **Paso 2 — Despliegue de código compatible con `store_id`, `withTenantContext` y separación de rutas transversales:**
   * Actualizar `src/db/schema.ts`, `/api/sync/sales` y `/api/invoices/confirm` para enviar siempre `storeId` al insertar en `sale_items` y `supplier_invoice_items`.
   * **Resolución de sesión en una única transacción RLS (`withTenantContext`):** Verificar primero la firma HMAC de `pos_store_session` en memoria (`verifyStoreSession` → `storeId`) y abrir una sola transacción `withTenantDb(storeId, async (tx) => ...)` (con `SELECT set_config('app.current_store_id', storeId, true)`), dentro de la cual se lee `stores` (`id = storeId AND is_active = true`), se construye `tenant` con `resolveStoreConfig(store)` y se ejecuta el handler con `{ tx, tenant }` (evitando `0` filas por RLS y ahorrando una segunda transacción por request; se mantienen además los filtros explícitos `eq(table.storeId, tenant.storeId)` en Drizzle).
   * **Separación estricta de rutas sin sesión de tienda:**
     1. `POST /api/auth/login` y `POST /api/invoices/qr-session/[token]`: resueltas con 2 funciones SQL acotadas `SECURITY DEFINER` propiedad de `neondb_owner` y `SET search_path = public, pg_temp` (`lookup_stores_by_access_hint` y `upload_invoice_by_qr_token`, verificando expiración, un solo uso y flag `aiInvoiceScanner`).
     2. `/api/admin/**`: resuelta mediante un cliente dedicado `src/db/admin.ts` (`adminDb`, pool `max: 2` con `DATABASE_ADMIN_URL` / `DATABASE_URL_UNPOOLED`), importado únicamente en `src/app/api/admin/**` detrás de `verifyMasterAdminSession()`, garantizando que `pos_app_user` carezca de `EXECUTE` sobre funciones administrativas.
   * Desplegar el código en Vercel (mientras `DATABASE_URL` sigue conectada como `neondb_owner`, `set_config` corre sin interrumpir tráfico).
3. **Paso 3 — Contracción, privilegios por columna, RLS y cambio de rol (`drizzle/0016b_contract_and_enable_rls.sql` + env en Vercel):**
   * En transacción dentro de `0016b`: re-ejecutar backfill delta (`WHERE store_id IS NULL`) para cubrir filas creadas durante la transición del Paso 2 → `ALTER COLUMN store_id SET NOT NULL` → `ADD CONSTRAINT ... FOREIGN KEY (store_id) REFERENCES stores(id) ON DELETE RESTRICT`.
   * Crear rol `pos_app_user` (`NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS`), sincronizar su contraseña en el pooler de Neon y configurar **`ALTER DEFAULT PRIVILEGES FOR ROLE neondb_owner IN SCHEMA public`** en tablas y secuencias.
   * **Privilegios granulares por columna en `stores` para `pos_app_user`:** Otorgar sobre `public.stores` exclusivamente `GRANT SELECT` y `GRANT UPDATE (name, rut, address, logo_url, primary_color, ticket_footer, ticket_width_mm, mp_access_token, mp_terminal_id, mp_operating_mode) ON TABLE public.stores TO pos_app_user;` (sin `INSERT`, sin `DELETE` y sin permiso en motor SQL para modificar `business_type`, `feature_overrides`, `ui_overrides`, `module_configs`, `monthly_invoice_limit`, `is_active` ni `access_code_hash`).
   * Activar `ENABLE ROW LEVEL SECURITY` + `FORCE ROW LEVEL SECURITY` (**sin cláusula `app.rls_bypass` abierta a `pos_app_user`**):
     * En las **12 tablas con `store_id`** (`products`, `sales`, `sale_items`, `stock_movements`, `supplier_invoices`, `supplier_invoice_items`, `invoice_upload_sessions`, `supplier_product_aliases`, `inventory_sync_mutations`, `invoice_ai_scans`, `credit_customers`, `credit_transactions`) comparando `store_id = nullif(current_setting('app.current_store_id', true), '')::uuid`.
     * En **`stores`** comparando `id = nullif(current_setting('app.current_store_id', true), '')::uuid`.
     * Excluir **`auth_rate_limits`** de RLS por `store_id` (tabla global pre-autenticación).
   * Cambiar `DATABASE_URL` en Vercel a la conexión `-pooler` de `pos_app_user` (conservando `DATABASE_URL_UNPOOLED` / `DATABASE_ADMIN_URL` con `neondb_owner`) y promover el deployment.
4. **Modularización interna opcional:** Descomponer internamente `src/components/invoice-scanner-modal.tsx` (>157 KB) y `src/components/import-catalog-modal.tsx` (>80 KB) en submódulos dentro de `src/features/`.

---

## 5. Matriz de Verificación y Criterios de Aceptación (Definition of Done)

| Categoría | Prueba obligatoria | Resultado esperado |
| :--- | :--- | :--- |
| **Seguridad QR (Fase 0)** | Invocar `GET /api/invoices/qr-session/[token]` sin sesión o autenticado como Almacén B para un token generado por Almacén A | Responde `401` (sin sesión) o `404` (otro almacén); el `POST` móvil con token vigente sigue subiendo la factura |
| **Paridad Post-Refactor (Fase 1)** | Cobrar en efectivo, tarjeta, mixto, fiado y Point Smart; usar reposición rápida en Caja y crear/editar productos online y offline | Paridad funcional 100%, `npx tsc --noEmit` y `npm run build` sin errores, menor bundle inicial por `next/dynamic` y despacho vía `POS_VIEW_REGISTRY` |
| **Modales Dinámicos Offline y `LazyModalErrorBoundary` (Fase 1)** | Abrir `/inventario`, cortar internet y pulsar *"📸 Encolar Factura"*; además simular fallo de carga de chunk (`ChunkLoadError`) en un modal dinámico con carrito activo | `invoice-scanner-modal.tsx` abre sin internet gracias a precache Serwist + preload en idle y encola la factura; ante un fallo de chunk, `LazyModalErrorBoundary` contiene el error sin desmontar `/caja` ni perder el carrito |
| **Upgrade Dexie Sin Pérdida (Fase 2)** | Tener ventas pendientes en `salesOutbox` y mutaciones en `inventoryOutbox` antes del cambio, cargar la versión nueva y reconectar red | `0` errores `VersionError` en IndexedDB; la cola previa sincroniza íntegra con Neon (`metadata: {}`) |
| **Logout Seguro y Cambio de Tienda con Colas Pendientes (Fase 2–3)** | Con ventas pendientes offline en Almacén A, pulsar *"Cambiar local"*, elegir conservar la cola respaldada e iniciar sesión en Almacén B desde `/login` | El sistema bloquea el borrado silencioso, advierte las operaciones pendientes, limpia `localStorage` sin parpadeo visual del branding de Almacén A en Almacén B (`pos_almacen_chile_${storeB}`) y conserva intacta la cola de `pos_almacen_chile_${storeA}` para sincronizar cuando Almacén A reingrese |
| **Retrocompatibilidad `0015` y Cuota IA Única (Fase 2)** | Aplicar `0015_store_verticals_and_features.sql` sobre copia de datos reales en rama Neon `dev-multi-rubro` | Todos los almacenes existentes mantienen `business_type = 'almacen'`, sus 9 módulos en `true`, `stores.monthly_invoice_limit` como única fuente de cuota IA, catálogo, ventas y Point sin cortes |
| **Aislamiento de Módulos entre Almacenes (Fase 2–3)** | Configurar Almacén A con todos los módulos activos y Almacén B con `fiados: false`, `bulkWeight: false`, `analyticsAdvanced: false` y otro color primario | Almacén A ve todo; en Almacén B desaparecen pestañas/botones/controles desactivados, `/fiados` y `/estadisticas` redirigen a `/caja`, y llamar `/api/credit-customers` o `/api/analytics` devuelve `403 MODULE_DISABLED` |
| **Persistencia Offline de Configuración y `403` (Fase 3)** | Con Almacén B abierto, cortar internet, recargar `/caja` e `/inventario`; además simular respuesta `403 MODULE_DISABLED` en sync | El tema visual, `labels` y módulos ocultos se mantienen 100% offline desde Dexie; `sync-engine.ts` detiene la tarea `403` sin entrar en loop infinito |
| **Despliegue *Expand-and-Contract* `0016a`/`0016b` Sin Caída (Fase 4)** | Aplicar `0016a` → sincronizar ventas/facturas con el código previo → desplegar Paso 2 → aplicar `0016b` y cambiar `DATABASE_URL` a `pos_app_user` | `0` errores `23502` / `42703` durante la transición; el re-backfill delta cubre filas intermedias antes de `SET NOT NULL` |
| **Endurecimiento RLS y Privilegios de Columnas en `stores` (Fase 4)** | Consultar/mutar con `pos_app_user` sin `set_config`, leer IDs de Almacén A desde sesión de Almacén B en `-pooler`, o intentar `INSERT`/`DELETE`/`UPDATE` de `business_type` o `feature_overrides` en `stores` con `pos_app_user` | `0` filas cross-tenant, lecturas sin contexto vacías y `ERROR 42501 (permission denied)` al intentar escalar columnas administrativas de `stores`; `/api/admin/**` opera exclusivamente vía `adminDb` |
