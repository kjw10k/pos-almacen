import { NextResponse } from "next/server";
import { getActiveStore, StoreAuthError } from "@/db/store";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const store = await getActiveStore();
    return NextResponse.json(
      {
        authenticated: true,
        store: {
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
            store.mpOperatingMode === "PDV" ||
            store.mpOperatingMode === "STANDALONE"
              ? store.mpOperatingMode
              : null,
        },
      },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    if (err instanceof StoreAuthError) {
      return NextResponse.json(
        { authenticated: false, error: err.message },
        { status: 401, headers: { "Cache-Control": "no-store" } }
      );
    }
    return NextResponse.json(
      { authenticated: false, error: "Error verificando sesión." },
      { status: 500 }
    );
  }
}
