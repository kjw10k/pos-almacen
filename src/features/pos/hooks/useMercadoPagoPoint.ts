"use client";

import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import type { PaymentMethod } from "@/lib/currency";
import { saveLocalStoreConfig, type LocalStoreInfo } from "@/lib/offline/db";
import type { SyncEngineState } from "@/lib/offline/sync-engine";

interface UseMercadoPagoPointParams {
  enabled?: boolean;
  resolvedStore: LocalStoreInfo;
  syncState: SyncEngineState;
  paymentMethod: PaymentMethod;
  totalGross: number;
  mixedCardRemaining: number;
  canConfirmSale: boolean;
  flashFeedback: (type: "success" | "error", text: string) => void;
  searchInputRef: RefObject<HTMLInputElement | null>;
}

export function useMercadoPagoPoint({
  enabled = true,
  resolvedStore,
  syncState,
  paymentMethod,
  totalGross,
  mixedCardRemaining,
  canConfirmSale,
  flashFeedback,
  searchInputRef,
}: UseMercadoPagoPointParams) {
  const [mpPointModalOpen, setMpPointModalOpen] = useState(false);
  const [switchingMpMode, setSwitchingMpMode] = useState(false);

  const hasLinkedMpTerminal = Boolean(
    enabled &&
      resolvedStore.mpTerminalId &&
      resolvedStore.mpHasAccessToken !== false
  );
  const isMpInPdvMode =
    hasLinkedMpTerminal && resolvedStore.mpOperatingMode !== "STANDALONE";
  // Si hay terminal Point vinculada, Efectivo, Tarjeta y Pago Mixto SIEMPRE pasan por Point
  // (nunca cerrar la venta automáticamente sin confirmación real 'processed' aunque esté en STANDALONE u offline)
  const canUseMercadoPagoPoint =
    hasLinkedMpTerminal &&
    (paymentMethod === "cash" ||
      paymentMethod === "card" ||
      paymentMethod === "mixed");

  const mpChargeAmount =
    paymentMethod === "mixed" ? mixedCardRemaining : totalGross;

  const isMpPointModalActive =
    mpPointModalOpen &&
    Boolean(resolvedStore.mpTerminalId) &&
    mpChargeAmount > 0 &&
    (paymentMethod === "cash" ||
      paymentMethod === "card" ||
      paymentMethod === "mixed");

  const startMercadoPagoPointCharge = useCallback(() => {
    if (!canConfirmSale || !hasLinkedMpTerminal) return;
    const browserOffline =
      typeof navigator !== "undefined" && !navigator.onLine;
    if (!syncState.isOnline || browserOffline) {
      flashFeedback(
        "error",
        "❌ No se pudo conectar con la máquina Point (revisa Wi-Fi/4G o Modo PDV de la terminal)"
      );
      return;
    }
    setMpPointModalOpen(true);
  }, [canConfirmSale, hasLinkedMpTerminal, syncState.isOnline, flashFeedback]);

  const closeMpPointModal = useCallback(() => {
    setMpPointModalOpen(false);
    searchInputRef.current?.focus();
  }, [searchInputRef]);

  // Alternar o fijar el modo de la terminal Mercado Pago Point (PDV <-> Manual / STANDALONE)
  const setPointModeInCaja = useCallback(
    async (
      targetMode: "PDV" | "STANDALONE",
      reason: "manual_toggle" | "online_reconnect" = "manual_toggle"
    ) => {
      if (!resolvedStore.mpTerminalId || !syncState.isOnline) return;
      if (switchingMpMode) return;

      setSwitchingMpMode(true);
      try {
        const res = await fetch("/api/mercadopago/terminal-mode", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          cache: "no-store",
          body: JSON.stringify({
            terminalId: resolvedStore.mpTerminalId,
            operatingMode: targetMode,
          }),
        });
        const data = (await res.json().catch(() => null)) as
          | {
              ok?: boolean;
              error?: string;
              mpOperatingMode?: "PDV" | "STANDALONE";
            }
          | null;

        if (!res.ok || !data?.ok) {
          if (reason === "manual_toggle") {
            flashFeedback(
              "error",
              data?.error ??
                "No fue posible cambiar el modo de la máquina Point."
            );
          }
          return;
        }

        const appliedMode = data.mpOperatingMode ?? targetMode;
        const nextStore: LocalStoreInfo = {
          ...resolvedStore,
          mpOperatingMode: appliedMode,
        };
        await saveLocalStoreConfig(nextStore);

        flashFeedback(
          "success",
          reason === "online_reconnect"
            ? "📡 Internet recuperado: Point conectada en Modo PDV"
            : appliedMode === "PDV"
              ? "✓ Point cambiada a Modo PDV"
              : "✓ Point cambiada a Modo Manual"
        );
      } catch {
        if (reason === "manual_toggle") {
          flashFeedback("error", "Sin conexión para conectar la máquina Point.");
        }
      } finally {
        setSwitchingMpMode(false);
      }
    },
    [resolvedStore, syncState.isOnline, switchingMpMode, flashFeedback]
  );

  // Auto-reconexión a PDV al recuperar conexión a internet (offline -> online)
  const prevOnlineRef = useRef<boolean>(syncState.isOnline);
  const setPointModeRef = useRef(setPointModeInCaja);
  setPointModeRef.current = setPointModeInCaja;

  useEffect(() => {
    const wasOnline = prevOnlineRef.current;
    prevOnlineRef.current = syncState.isOnline;

    if (!wasOnline && syncState.isOnline && hasLinkedMpTerminal) {
      void setPointModeRef.current("PDV", "online_reconnect");
    }
  }, [syncState.isOnline, hasLinkedMpTerminal]);

  return {
    mpPointModalOpen,
    setMpPointModalOpen,
    switchingMpMode,
    hasLinkedMpTerminal,
    isMpInPdvMode,
    canUseMercadoPagoPoint,
    mpChargeAmount,
    isMpPointModalActive,
    startMercadoPagoPointCharge,
    closeMpPointModal,
    setPointModeInCaja,
  };
}
