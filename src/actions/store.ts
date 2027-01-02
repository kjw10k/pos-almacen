"use server";

import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { quickCommonItemPresetSchema } from "@/config/verticals";
import { db } from "@/db";
import { stores } from "@/db/schema";
import { getActiveStore, invalidateActiveStoreCache } from "@/db/store";
import type { LocalStoreInfo } from "@/lib/offline/db";
import type { QuickCommonItemPreset } from "@/lib/sale-item-types";
import {
  FeatureDisabledError,
  requireFeature,
  requireTenant,
  serializeStoreForClient,
} from "@/lib/tenant";
import {
  updateStoreSettingsSchema,
  type UpdateStoreSettingsInput,
} from "@/lib/validations";

export interface StoreActionResult {
  ok: boolean;
  data?: LocalStoreInfo;
  error?: string;
}

export async function getStoreSettingsAction(): Promise<StoreActionResult> {
  try {
    const store = await getActiveStore(true);
    return { ok: true, data: serializeStoreForClient(store) };
  } catch (err) {
    console.error("[getStoreSettingsAction] Error:", err);
    return {
      ok: false,
      error: "No fue posible cargar la configuración desde Neon.",
    };
  }
}

export async function updateStoreSettingsAction(
  input: UpdateStoreSettingsInput
): Promise<StoreActionResult> {
  const parsed = updateStoreSettingsSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      error:
        parsed.error.issues[0]?.message ??
        "Revisa los datos ingresados para el almacén.",
    };
  }

  try {
    const active = await getActiveStore();
    const data = parsed.data;

    // Esta acción actualiza solo datos generales/visuales y jamás sobrescribe mp_access_token ni mp_terminal_id.
    const [updated] = await db
      .update(stores)
      .set({
        name: data.name,
        rut: data.rut,
        address: data.address,
        logoUrl: data.logoUrl,
        primaryColor: data.primaryColor,
        ticketFooter: data.ticketFooter,
        ticketWidthMm: data.ticketWidthMm,
      })
      .where(eq(stores.id, active.id))
      .returning();

    if (!updated) {
      return { ok: false, error: "No se encontró el almacén activo." };
    }

    invalidateActiveStoreCache();
    revalidatePath("/configuracion");
    revalidatePath("/caja");
    revalidatePath("/");

    return { ok: true, data: serializeStoreForClient(updated) };
  } catch (err) {
    console.error("[updateStoreSettingsAction] Error:", err);
    return {
      ok: false,
      error:
        "No fue posible guardar la configuración. Verifica tu conexión a internet.",
    };
  }
}

const quickCommonItemsListSchema = z
  .array(quickCommonItemPresetSchema)
  .max(16, "Máximo 16 accesos rápidos por local.");

export async function updateQuickCommonItemsAction(
  items: QuickCommonItemPreset[]
): Promise<StoreActionResult> {
  const parsed = quickCommonItemsListSchema.safeParse(items);
  if (!parsed.success) {
    return {
      ok: false,
      error:
        parsed.error.issues[0]?.message ??
        "Revisa los datos de los accesos rápidos.",
    };
  }

  try {
    const tenant = await requireTenant();
    requireFeature(tenant, "commonProducts");
    const active = tenant.store;
    const nextModuleConfigs = {
      ...(active.moduleConfigs ?? {}),
      quickCommonItems: parsed.data,
    };

    const [updated] = await db
      .update(stores)
      .set({
        moduleConfigs: nextModuleConfigs,
      })
      .where(eq(stores.id, active.id))
      .returning();

    if (!updated) {
      return { ok: false, error: "No se encontró el almacén activo." };
    }

    invalidateActiveStoreCache();
    revalidatePath("/configuracion");
    revalidatePath("/caja");

    return { ok: true, data: serializeStoreForClient(updated) };
  } catch (err) {
    if (err instanceof FeatureDisabledError) {
      return { ok: false, error: "MODULE_DISABLED" };
    }
    console.error("[updateQuickCommonItemsAction] Error:", err);
    return {
      ok: false,
      error:
        "No fue posible guardar los accesos rápidos. Verifica tu conexión a internet.",
    };
  }
}
