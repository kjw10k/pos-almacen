"use client";

import { useStoreConfig } from "@/components/store-config-provider";
import { usePosEngine } from "@/features/pos/hooks/usePosEngine";
import { getPosView } from "@/features/pos/registry";

export default function CajaPage() {
  const { storeConfig } = useStoreConfig();
  const engine = usePosEngine({
    scannerFirst: storeConfig.posLayout === "scanner-list",
    storeConfig,
  });
  const PosView = getPosView(storeConfig.posLayout);

  return <PosView engine={engine} />;
}
