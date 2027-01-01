---
name: pos-chile
description: >-
  Mandatory architecture, domain, database, Offline-First PWA (Dexie.js), and UI
  rules for the Chilean Point of Sale (POS) and future multi-tenant SaaS
  application. Activate this skill whenever designing schemas, writing SQL or
  ORM queries, implementing sales or stock movements, building Offline-First
  IndexedDB/Dexie sync or PWA Service Workers, formatting prices or taxes (CLP
  and 19% IVA), building POS or inventory screens, or integrating AI invoice
  reading with Gemini.
---

# Reglas Obligatorias de Arquitectura y Dominio — POS Almacén Chile (SaaS-Ready & Offline-First)

Estas reglas son **estrictas e innegociables** en todo el ciclo de vida del proyecto. Deben aplicarse junto con las skills oficiales `neon` / `neon-postgres`, `postgres-best-practices` y `gemini-api-dev`.

---

## 1. Stack Tecnológico Obligatorio

* **Framework Full-Stack:** Next.js (exclusivamente **App Router** `app/`, Server Components donde aplique y Route Handlers / Server Actions tipados para sincronización y mutaciones).
* **Lenguaje:** TypeScript estricto (`strict: true`, sin `any`). Validación en runtime con esquemas tipados (`zod`).
* **Estilos y UI:** Tailwind CSS (enfocado en alta legibilidad, contraste para pantallas de caja, atajos de teclado y compatibilidad con lectores láser/USB de código de barras).
* **PWA y Persistencia Local Offline-First:**
  * **PWA Instalable:** Web App Manifest (`app/manifest.ts`) + Service Worker (`@serwist/next` o Service Worker dedicado) con precache del *App Shell* para abrir y cobrar sin internet.
  * **Base de Datos en Navegador:** **Dexie.js** (sobre IndexedDB) + `dexie-react-hooks` (`useLiveQuery`) como espejo reactivo del catálogo y cola transaccional (*Outbox*) de ventas pendientes.
* **Base de Datos en la Nube:** Neon Postgres (Lakebase Postgres).
  * Usar `DATABASE_URL` (conexión *pooled* `-pooler`) para tráfico de la aplicación web y endpoints de sincronización.
  * Usar `DATABASE_URL_UNPOOLED` / conexión directa para migraciones de esquema (`DDL`).
  * Diseñar todas las entidades principales pensando en escalabilidad **SaaS Multi-Tenant** (incluyendo `store_id` desde la base para evitar reescrituras destructivas al abrir el sistema a múltiples almacenes).

---

## 2. Integridad de Inventario y Transacciones Atómicas

**Regla de Oro:** Ninguna venta, sincronización offline, anulación, ajuste ni entrada de mercadería puede modificar tablas de documentos y stock por separado fuera de una transacción.

1. **Atomicidad en Neon Postgres (`ACID`):**
   * Toda operación de **venta** (crear cabecera de venta + insertar líneas de detalle + descontar stock + registrar movimiento en kardex) y toda **entrada de mercadería** DEBE ejecutarse dentro de una **única transacción atómica en Postgres** (`BEGIN ... COMMIT`, o `db.transaction(async (tx) => ...)`).
   * Si falla cualquier validación o línea, toda la transacción hace `ROLLBACK` automático.
2. **Prevención de Condiciones de Carrera, Deadlocks y Stock Negativo:**
   * Ordenar siempre los ítems por `product_id ASC` antes de actualizar filas en una transacción multi-producto.
   * Validar atómicamente en el `UPDATE` (`UPDATE products SET stock = stock - $qty, updated_at = now() WHERE id = $id AND store_id = $storeId AND stock >= $qty RETURNING stock`), verificando que todas las filas esperadas fueron actualizadas antes del `COMMIT`.
   * Mantener restricción a nivel de motor SQL (`CHECK (stock >= 0)`) como última línea de defensa en la base de datos.
   * Para transacciones interactivas multi-sentencia en Neon, utilizar `pg` (`Pool`) o `@neondatabase/serverless` (`Pool` / WebSocket), nunca consultas HTTP aisladas sin transacción.

---

## 3. Arquitectura Offline-First y Sincronización Idempotente (Dexie.js ↔ Neon)

1. **Cobro Local Atómico en IndexedDB:**
   * En la vista de Caja (`/caja`), la lectura del catálogo y el cobro operan primero contra **Dexie.js** (`db.transaction('rw', db.products, db.salesOutbox, ...)`), descontando el stock local al instante y encolando la venta con `clientSaleId = crypto.randomUUID()` y `soldAt` (fecha/hora exacta del cobro real en mostrador).
2. **Prohibido Sincronizar Stock Absoluto:**
   * El navegador **JAMÁS** debe enviar `stock = X` para sobrescribir el stock en Neon. Siempre debe enviar el **evento inmutable de venta** (con sus deltas `-quantity`), dejando que Neon aplique `stock = stock - quantity` transaccionalmente.
3. **Idempotencia Estricta (`client_sale_id`):**
   * La tabla `sales` en Neon debe exigir `UNIQUE (store_id, client_sale_id)`. Si un corte de Wi-Fi interrumpe la respuesta HTTP y Dexie reintenta enviar la misma venta, el servidor debe detectar el `client_sale_id` ya procesado y responder éxito (`already_synced`) **sin volver a descontar stock ni duplicar la venta**.
4. **Orden Estricto del Motor de Sincronización y Exclusión Mutua:**
   * Proteger el ciclo de sincronización con **Web Locks API** (`navigator.locks`) para evitar que dos pestañas abiertas sincronicen la misma cola simultáneamente.
   * Ejecutar siempre **1° Push de `salesOutbox` (FIFO)** y **2° Pull incremental del catálogo** (`updated_at > lastCatalogSyncAt`) usando *soft-delete* (`is_active`) para no pisar descuentos locales pendientes ni dejar productos huérfanos en IndexedDB.
   * Verificar conectividad real contra un endpoint liviano (`/api/health`) además de eventos `online`/`offline` del navegador (evitando falsos positivos cuando hay Wi-Fi local sin salida a internet).

---

## 4. Moneda Chilena (CLP) y Tributación (IVA 19%)

1. **Pesos Chilenos sin Decimales:**
   * Todos los montos monetarios en Neon, Dexie.js, backend y frontend se almacenan y operan como **números enteros (`INTEGER`) en CLP**, jamás `FLOAT` ni decimales.
   * Formateo visual estándar chileno con `Intl.NumberFormat('es-CL', { style: 'currency', currency: 'CLP', maximumFractionDigits: 0 })` (ej. `$1.990`, `$12.500`).
2. **Cálculo y Desglose de IVA (19%):**
   * Tasa legal vigente en Chile: **19%** (`IVA_RATE = 0.19`).
   * **Inventario / Compras:** El costo de proveedor en facturas chilenas viene expresado como **Precio Costo Neto** (sin IVA).
   * **Caja / Ventas a Público (Boleta):** El precio en góndola/caja es **Precio de Venta Bruto (IVA incluido)**.
   * **Fórmula estándar sin descuadre por redondeo** a partir de un total bruto `totalConIva` (entero CLP):
     * `montoNeto = Math.round(totalConIva / 1.19)`
     * `montoIva = totalConIva - montoNeto` *(garantiza siempre `montoNeto + montoIva === totalConIva` exacto peso a peso)*.
   * Cuando se calcula precio con IVA desde un monto neto:
     * `iva = Math.round(neto * 0.19)`
     * `bruto = neto + iva`
   * Todo registro de venta (en Dexie y en Neon) debe persistir explícitamente `net_amount`, `tax_amount` (IVA 19%), `total_amount` y `tax_rate = 19`.

---

## 5. Lector de Facturas por IA — Revisión Humana Obligatoria (Human-in-the-Loop)

Para el módulo de ingesta de facturas de proveedores mediante foto o PDF usando la API de Google Gemini (`@google/genai` con **Structured Outputs** según la skill `gemini-api-dev`):

1. **Prohibido impactar stock directamente desde la IA:**
   * La respuesta estructurada de Gemini **NUNCA** debe ejecutar un `UPDATE` sobre `products.stock` de forma automática.
2. **Flujo obligatorio en dos etapas:**
   * **Etapa 1 — Extracción y Borrador (`draft` / `pending_review`):** Gemini extrae cabecera (RUT emisor, folio, fecha, neto, IVA, total) e ítems (descripción, código/SKU proveedor, cantidad, costo unitario neto, descuento) y los presenta en una **Pantalla de Revisión Humana**.
   * **Etapa 2 — Validación Humana y Confirmación Atómica:** El usuario revisa en pantalla, corrige posibles errores de OCR/IA, vincula ítems con productos existentes o crea nuevos, define precios de venta con IVA y presiona **"Confirmar e Ingresar a Stock"**, disparando recién ahí la transacción atómica en Neon y actualizando `updated_at` para que el espejo Dexie.js reciba el nuevo stock automáticamente.

---

## 6. Checklist de Verificación antes de Entregar Código

- [ ] ¿Se usa Next.js App Router + TypeScript estricto + Tailwind CSS + PWA + Dexie.js + Neon Postgres?
- [ ] ¿El cobro en Caja funciona 100% offline descontando stock en Dexie.js y sincronizando luego de forma idempotente (`client_sale_id`) y atómica en Neon?
- [ ] ¿Las mutaciones de ventas o entradas de stock en Neon ocurren dentro de una única transacción SQL atómica con protección contra condiciones de carrera?
- [ ] ¿Todos los precios/totales están en `INTEGER` (CLP sin decimales) y cuadra `neto + iva === total` al 19%?
- [ ] ¿Cualquier flujo con IA/facturas pasa obligatoriamente por pantalla de revisión humana antes de tocar el stock?

---

## 7. Contrato para Agregar un Nuevo Rubro (Arquitectura Multi-Rubro)

El sistema opera sobre un único código base extensible. Para incorporar un nuevo rubro (vertical) en el futuro sin reescribir Caja, Inventario ni el motor Offline-First (`Dexie.js`), sigue estrictamente estos **4 pasos**:

1. **Registrar el `VerticalPreset` y sus schemas Zod en `src/config/verticals.ts`:**
   * Agrega el nuevo slug al tipo `BusinessType` (compatible con el `CHECK` `^[a-z0-9_-]{2,32}$` en `stores.business_type`, sin requerir `ALTER TABLE`).
   * Registra la entrada en `VERTICAL_PRESETS` definiendo `posLayout`, `defaultFeatures` (sobre los módulos reales existentes), `defaultModuleConfigs` *(sin duplicar `stores.monthly_invoice_limit`)*, `labels`, `defaultDepartments`, `defaultTheme` y los schemas Zod `productMetadataSchema` / `saleMetadataSchema` (objetos JSON planos `< 4 KB`, sin Base64/binarios).
2. **Registrar layout alternativo de Caja en `POS_VIEW_REGISTRY` (solo si el rubro lo necesita):**
   * Si el nuevo rubro requiere una interfaz distinta a `"scanner-list"` (ej. grilla táctil o mesas), agrega el identificador a `PosLayout`, crea su vista en `src/features/pos/views/` consumiendo el motor compartido `usePosEngine()` y regístrala en `POS_VIEW_REGISTRY` (`src/features/pos/registry.ts`). `src/app/caja/page.tsx` la despachará automáticamente vía `storeConfig.posLayout`.
3. **Inyectar campos específicos de catálogo en `VerticalProductFields` (para atributos ligeros):**
   * Registra los inputs propios del rubro dentro del slot `VerticalProductFields` (`src/features/inventory/components/VerticalProductFields.tsx`), leyendo y escribiendo sobre `product.metadata` sin modificar la estructura base de `ProductFormModal`.
4. **Crear tablas SQL dedicadas con `store_id` únicamente para entidades relacionales complejas:**
   * Usa `products.metadata` / `sales.metadata` solo para atributos ligeros de consulta puntual. Si el nuevo rubro requiere entidades relacionales propias (ej. recetas, lotes con vencimiento trazable o mesas/comandas), crea tablas dedicadas con `store_id uuid NOT NULL REFERENCES stores(id)` mediante una migración SQL aditiva idempotente (`drizzle/00XX_*.sql`) aplicada sobre `DATABASE_URL_UNPOOLED` (nunca `drizzle-kit generate` a ciegas).
