"use server";

import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { stores } from "@/db/schema";
import { getActiveStore, invalidateActiveStoreCache } from "@/db/store";
import type { LocalStoreInfo } from "@/lib/offline/db";
import {
  updateStoreSettingsSchema,
  type UpdateStoreSettingsInput,
} from "@/lib/validations";

export interface StoreActionResult {
  ok: boolean;
  data?: LocalStoreInfo;
  error?: string;
}

function serializeStore(row: {
  id: string;
  name: string;
  accessCodeHint: string;
  rut: string | null;
  address: string | null;
  logoUrl: string | null;
  primaryColor: string;
  ticketFooter: string | null;
  ticketWidthMm: number;
  taxRate: number;
  mpAccessToken: string | null;
  mpTerminalId: string | null;
  mpOperatingMode: string | null;
}): LocalStoreInfo {
  return {
    id: row.id,
    name: row.name,
    accessCodeHint: row.accessCodeHint,
    rut: row.rut,
    address: row.address,
    logoUrl: row.logoUrl,
    primaryColor: row.primaryColor || "#10b981",
    ticketFooter: row.ticketFooter,
    ticketWidthMm: row.ticketWidthMm === 58 ? 58 : 80,
    taxRate: row.taxRate,
    mpHasAccessToken: Boolean(row.mpAccessToken && row.mpAccessToken.trim().length > 0),
    mpTerminalId: row.mpTerminalId ?? null,
    mpOperatingMode:
      row.mpOperatingMode === "PDV" || row.mpOperatingMode === "STANDALONE"
        ? row.mpOperatingMode
        : null,
  };
}

export async function getStoreSettingsAction(): Promise<StoreActionResult> {
  try {
    const store = await getActiveStore(true);
    return { ok: true, data: serializeStore(store) };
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

    return { ok: true, data: serializeStore(updated) };
  } catch (err) {
    console.error("[updateStoreSettingsAction] Error:", err);
    return {
      ok: false,
      error:
        "No fue posible guardar la configuración. Verifica tu conexión a internet.",
    };
  }
}
