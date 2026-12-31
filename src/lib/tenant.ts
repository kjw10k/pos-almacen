import { NextResponse } from "next/server";
import {
  resolveStoreConfig,
  type ResolvedStoreConfig,
  type StoreFeatureKey,
  type StoreFeatureOverrides,
  type StoreModuleConfigs,
  type StoreUiOverrides,
} from "@/config/verticals";
import type { StoreRow } from "@/db/schema";
import { getActiveStore, StoreAuthError } from "@/db/store";
import type { LocalStoreInfo } from "@/lib/offline/db";

export { StoreAuthError };

export class FeatureDisabledError extends Error {
  public readonly statusCode = 403;
  public readonly module: StoreFeatureKey;

  constructor(featureKey: StoreFeatureKey) {
    super(`El módulo "${featureKey}" está desactivado para este local.`);
    this.name = "FeatureDisabledError";
    this.module = featureKey;
  }
}

export interface TenantContext {
  storeId: string;
  store: StoreRow;
  storeConfig: ResolvedStoreConfig;
}

/**
 * Resuelve la tienda activa estrictamente desde la cookie firmada `pos_store_session`
 * junto con su configuración multi-rubro resuelta (`resolveStoreConfig`).
 */
export async function requireTenant(
  forceRefresh = false
): Promise<TenantContext> {
  const store = await getActiveStore(forceRefresh);
  const storeConfig = resolveStoreConfig(store);
  return {
    storeId: store.id,
    store,
    storeConfig,
  };
}

/**
 * Verifica server-side que el módulo opcional esté habilitado para la tienda activa.
 * Lanza `FeatureDisabledError` (HTTP 403 `{ error: "MODULE_DISABLED", module }`).
 */
export function requireFeature(
  tenant: TenantContext,
  featureKey: StoreFeatureKey
): void {
  if (!tenant.storeConfig.features[featureKey]) {
    throw new FeatureDisabledError(featureKey);
  }
}

export function featureDisabledResponse(
  err: FeatureDisabledError
): NextResponse {
  return NextResponse.json(
    {
      error: "MODULE_DISABLED",
      module: err.module,
      message: err.message,
    },
    { status: 403, headers: { "Cache-Control": "no-store" } }
  );
}

/**
 * Serializador canónico de `stores` hacia el cliente (propagando `storeConfig` y overrides
 * en `/api/sync/catalog`, `/api/auth/login`, `/api/auth/session` y `src/actions/store.ts`).
 */
export function serializeStoreForClient(store: StoreRow): LocalStoreInfo {
  const storeConfig = resolveStoreConfig(store);
  return {
    id: store.id,
    name: store.name,
    accessCodeHint: store.accessCodeHint,
    rut: store.rut,
    address: store.address,
    logoUrl: store.logoUrl,
    primaryColor: store.primaryColor || "#10b981",
    ticketFooter: store.ticketFooter,
    ticketWidthMm: store.ticketWidthMm === 58 ? 58 : 80,
    taxRate: store.taxRate,
    mpHasAccessToken: Boolean(
      store.mpAccessToken && store.mpAccessToken.trim().length > 0
    ),
    mpTerminalId: store.mpTerminalId ?? null,
    mpOperatingMode:
      store.mpOperatingMode === "PDV" || store.mpOperatingMode === "STANDALONE"
        ? store.mpOperatingMode
        : null,
    businessType: store.businessType,
    featureOverrides:
      (store.featureOverrides as StoreFeatureOverrides | undefined) ?? {},
    uiOverrides: (store.uiOverrides as StoreUiOverrides | undefined) ?? {},
    moduleConfigs:
      (store.moduleConfigs as StoreModuleConfigs | undefined) ?? {},
    storeConfig,
  };
}
