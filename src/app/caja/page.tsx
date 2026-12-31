"use client";

import { usePosEngine } from "@/features/pos/hooks/usePosEngine";
import { getPosView } from "@/features/pos/registry";
import type { PosLayout } from "@/features/pos/types";

const DEFAULT_POS_LAYOUT: PosLayout = "scanner-list";

export default function CajaPage() {
  const posLayout: PosLayout = DEFAULT_POS_LAYOUT;
  const engine = usePosEngine({
    scannerFirst: posLayout === "scanner-list",
  });
  const PosView = getPosView(posLayout);

  return <PosView engine={engine} />;
}
