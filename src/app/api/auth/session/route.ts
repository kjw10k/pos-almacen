import { NextResponse } from "next/server";
import {
  requireTenant,
  serializeStoreForClient,
  StoreAuthError,
} from "@/lib/tenant";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const { store } = await requireTenant();
    return NextResponse.json(
      {
        authenticated: true,
        store: serializeStoreForClient(store),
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
