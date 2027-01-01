"use client";

import { useLiveQuery } from "dexie-react-hooks";
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import {
  resolveStoreConfig,
  type ResolvedModuleConfigs,
  type ResolvedStoreConfig,
  type StoreFeatureFlags,
  type StoreFeatureKey,
  type StoreLabels,
  type StoreTheme,
} from "@/config/verticals";
import {
  getLocalStoreConfig,
  loadLastStoreConfigSnapshot,
  type LocalStoreInfo,
} from "@/lib/offline/db";

const DEFAULT_RESOLVED_CONFIG: ResolvedStoreConfig = resolveStoreConfig(null);

export interface StoreConfigContextValue {
  storeInfo: LocalStoreInfo | null;
  storeConfig: ResolvedStoreConfig;
  features: StoreFeatureFlags;
  labels: StoreLabels;
  theme: StoreTheme;
  moduleConfigs: ResolvedModuleConfigs;
  isLoaded: boolean;
}

const StoreConfigContext = createContext<StoreConfigContextValue>({
  storeInfo: null,
  storeConfig: DEFAULT_RESOLVED_CONFIG,
  features: DEFAULT_RESOLVED_CONFIG.features,
  labels: DEFAULT_RESOLVED_CONFIG.labels,
  theme: DEFAULT_RESOLVED_CONFIG.theme,
  moduleConfigs: DEFAULT_RESOLVED_CONFIG.moduleConfigs,
  isLoaded: false,
});

export function StoreConfigProvider({ children }: { children: ReactNode }) {
  const [snapshotConfig, setSnapshotConfig] =
    useState<ResolvedStoreConfig | null>(null);
  const [snapshotChecked, setSnapshotChecked] = useState(false);

  // Hidratación rápida desde localStorage tras montaje (0 hydration mismatch con SSR)
  useEffect(() => {
    const cached = loadLastStoreConfigSnapshot();
    if (cached) {
      setSnapshotConfig(cached);
    }
    setSnapshotChecked(true);
  }, []);

  // Fuente reactiva 100% offline desde IndexedDB (Dexie.js)
  const localStore = useLiveQuery(async () => {
    const cfg = await getLocalStoreConfig();
    return cfg ?? null;
  }, []);

  const storeConfig = useMemo<ResolvedStoreConfig>(() => {
    if (localStore) {
      return localStore.storeConfig ?? resolveStoreConfig(localStore);
    }
    if (snapshotConfig) {
      return snapshotConfig;
    }
    return DEFAULT_RESOLVED_CONFIG;
  }, [localStore, snapshotConfig]);

  const isLoaded = localStore !== undefined || snapshotChecked;

  // Variables CSS dinámicas con contraste accesible YIQ
  useEffect(() => {
    if (typeof document === "undefined") return;
    const root = document.documentElement;
    root.style.setProperty("--store-primary", storeConfig.theme.primaryColor);
    root.style.setProperty("--store-primary-fg", storeConfig.theme.primaryFg);
    root.style.setProperty("--store-accent", storeConfig.theme.accentColor);
    root.style.setProperty("--store-accent-fg", storeConfig.theme.accentFg);
  }, [storeConfig.theme]);

  const value = useMemo<StoreConfigContextValue>(
    () => ({
      storeInfo: localStore ?? null,
      storeConfig,
      features: storeConfig.features,
      labels: storeConfig.labels,
      theme: storeConfig.theme,
      moduleConfigs: storeConfig.moduleConfigs,
      isLoaded,
    }),
    [localStore, storeConfig, isLoaded]
  );

  return (
    <StoreConfigContext.Provider value={value}>
      {children}
    </StoreConfigContext.Provider>
  );
}

export function useStoreConfig(): StoreConfigContextValue {
  return useContext(StoreConfigContext);
}

interface FeatureGateProps {
  feature: StoreFeatureKey;
  children: ReactNode;
  fallback?: ReactNode;
}

export function FeatureGate({
  feature,
  children,
  fallback = null,
}: FeatureGateProps) {
  const { features } = useStoreConfig();
  if (!features[feature]) {
    return <>{fallback}</>;
  }
  return <>{children}</>;
}
