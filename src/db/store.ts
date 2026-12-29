import { and, eq } from "drizzle-orm";
import { cookies } from "next/headers";
import { STORE_SESSION_COOKIE, verifyStoreSession } from "@/lib/auth";
import { db } from "./index";
import { stores, type StoreRow } from "./schema";

export class StoreAuthError extends Error {
  public readonly statusCode = 401;

  constructor(
    message = "Sesión expirada o tienda inactiva. Ingresa con tu clave de acceso."
  ) {
    super(message);
    this.name = "StoreAuthError";
  }
}

/**
 * Mantenido por compatibilidad; ahora la tienda se resuelve estrictamente por sesión HTTP-only.
 */
export function invalidateActiveStoreCache(): void {
  // Sin caché global en modo SaaS Multi-Tenant
}

/**
 * Resuelve la tienda activa estrictamente desde la cookie HTTP-only firmada
 * (aislamiento SaaS Multi-Tenant por store_id).
 */
export async function getActiveStore(_forceRefresh = false): Promise<StoreRow> {
  const cookieStore = await cookies();
  const rawToken = cookieStore.get(STORE_SESSION_COOKIE)?.value;
  const storeId = await verifyStoreSession(rawToken);

  if (!storeId) {
    throw new StoreAuthError();
  }

  const [store] = await db
    .select()
    .from(stores)
    .where(and(eq(stores.id, storeId), eq(stores.isActive, true)))
    .limit(1);

  if (!store) {
    throw new StoreAuthError(
      "Tu tienda fue desactivada o ya no existe. Contacta al administrador."
    );
  }

  return store;
}
