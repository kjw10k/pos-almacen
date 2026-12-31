import type { ComponentType } from "react";
import type { PosLayout } from "./types";
import { AlmacenPosView, type PosViewProps } from "./views/AlmacenPosView";

export type { PosViewProps };

export const POS_VIEW_REGISTRY: Record<PosLayout, ComponentType<PosViewProps>> =
  {
    "scanner-list": AlmacenPosView,
  };

export function getPosView(layout?: PosLayout): ComponentType<PosViewProps> {
  if (layout && layout in POS_VIEW_REGISTRY) {
    return POS_VIEW_REGISTRY[layout];
  }
  return AlmacenPosView;
}
