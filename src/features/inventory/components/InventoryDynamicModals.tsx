"use client";

import { Loader2 } from "lucide-react";
import dynamic from "next/dynamic";
import { useEffect } from "react";
import { LazyModalErrorBoundary } from "@/components/lazy-modal-error-boundary";
import type { StoreFeatureFlags } from "@/config/verticals";
import type { InventoryDataState } from "../hooks/useInventoryData";

function ModalLoadingOverlay({ label }: { label: string }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-[1px]">
      <div className="flex items-center gap-3 rounded-2xl bg-white px-6 py-4 text-sm font-bold text-slate-900 shadow-2xl">
        <Loader2
          className="h-5 w-5 animate-spin text-emerald-600"
          aria-hidden="true"
        />
        <span>{label}</span>
      </div>
    </div>
  );
}

const DynamicInvoiceScannerModal = dynamic(
  () =>
    import("@/components/invoice-scanner-modal").then(
      (mod) => mod.InvoiceScannerModal
    ),
  {
    ssr: false,
    loading: () => <ModalLoadingOverlay label="Cargando Lector de Facturas…" />,
  }
);

const DynamicImportCatalogModal = dynamic(
  () =>
    import("@/components/import-catalog-modal").then(
      (mod) => mod.ImportCatalogModal
    ),
  {
    ssr: false,
    loading: () => (
      <ModalLoadingOverlay label="Cargando Importador Excel/CSV…" />
    ),
  }
);

const DynamicStandardizeNamesModal = dynamic(
  () =>
    import("@/components/standardize-names-modal").then(
      (mod) => mod.StandardizeNamesModal
    ),
  {
    ssr: false,
    loading: () => (
      <ModalLoadingOverlay label="Cargando Estandarizador IA…" />
    ),
  }
);

const DynamicBulkPriceModal = dynamic(
  () =>
    import("@/components/bulk-price-modal").then((mod) => mod.BulkPriceModal),
  {
    ssr: false,
    loading: () => (
      <ModalLoadingOverlay label="Cargando Edición Masiva de Precios…" />
    ),
  }
);

interface InventoryDynamicModalsProps {
  data: InventoryDataState;
  features: StoreFeatureFlags;
  defaultTargetMarginPercent: number;
  preloadInvoiceScanner?: boolean;
}

export function InventoryDynamicModals({
  data,
  features,
  defaultTargetMarginPercent,
  preloadInvoiceScanner = true,
}: InventoryDynamicModalsProps) {
  const {
    products,
    outboxSnapshot,
    filteredProducts,
    selectedProducts,
    clearSelection,
    setToast,
    invoiceModalOpen,
    setInvoiceModalOpen,
    activeQueuedInvoice,
    setActiveQueuedInvoice,
    importModalOpen,
    setImportModalOpen,
    standardizeModalOpen,
    setStandardizeModalOpen,
    bulkPriceModalOpen,
    setBulkPriceModalOpen,
  } = data;

  // Preload no bloqueante en idle para garantizar disponibilidad offline de Factura e Importador CSV
  useEffect(() => {
    if (typeof window === "undefined") return;

    const preload = () => {
      if (preloadInvoiceScanner) {
        void import("@/components/invoice-scanner-modal").catch(() => {
          // Si no hay red o falló el preload, el ErrorBoundary cubrirá cualquier apertura manual
        });
      }
      void import("@/components/import-catalog-modal").catch(() => {
        // Fallback cubierto por LazyModalErrorBoundary
      });
    };

    if (typeof window.requestIdleCallback === "function") {
      const idleId = window.requestIdleCallback(preload, { timeout: 3000 });
      return () => {
        if (typeof window.cancelIdleCallback === "function") {
          window.cancelIdleCallback(idleId);
        }
      };
    }

    const timeoutId = window.setTimeout(preload, 1500);
    return () => {
      window.clearTimeout(timeoutId);
    };
  }, [preloadInvoiceScanner]);

  const handleCloseInvoiceModal = () => {
    setInvoiceModalOpen(false);
    setActiveQueuedInvoice(null);
  };

  return (
    <>
      {/* Escáner de Facturas IA (Gemini + Revisión Humana + Cola Offline) */}
      {features.aiInvoiceScanner && invoiceModalOpen && (
        <LazyModalErrorBoundary
          modalName="Escáner de Facturas IA"
          onDismiss={handleCloseInvoiceModal}
          resetKey={invoiceModalOpen}
        >
          <DynamicInvoiceScannerModal
            open={true}
            products={products ?? []}
            initialQueuedInvoice={activeQueuedInvoice}
            onClose={handleCloseInvoiceModal}
            onConfirmed={(result) => {
              setActiveQueuedInvoice(null);
              setToast({
                type: "success",
                text: `Factura de "${result.supplierName}" ingresada: +${result.totalUnitsAdded} un. (${result.updatedProductsCount} actualizados, ${result.createdProductsCount} nuevos).`,
                showRetryConflicts: (outboxSnapshot?.conflictCount ?? 0) > 0,
              });
            }}
          />
        </LazyModalErrorBoundary>
      )}

      {/* Importar Excel / CSV (Modo Directo/Offline sin IA y Modo Asistido con IA) */}
      {importModalOpen && (
        <LazyModalErrorBoundary
          modalName="Importar Catálogo Excel/CSV"
          onDismiss={() => setImportModalOpen(false)}
          resetKey={importModalOpen}
        >
          <DynamicImportCatalogModal
            open={true}
            existingProducts={products ?? []}
            isOnline={data.isOnline}
            isEffectivelyOffline={data.isEffectivelyOffline}
            aiEnabled={features.aiCatalogTools}
            familyPriceAlertsEnabled={features.familyPriceAlerts}
            defaultTargetMarginPercent={defaultTargetMarginPercent}
            onClose={() => setImportModalOpen(false)}
            onImported={(res) => {
              setToast({
                type: "success",
                text: res.savedOffline
                  ? `Importación offline guardada en Dexie.js: ${res.createdCount} creados, ${res.updatedCount} actualizados, ${res.skippedCount} omitidos. Se sincronizará automáticamente al volver internet.`
                  : `Importación completada: ${res.createdCount} creados, ${res.updatedCount} actualizados, ${res.skippedCount} omitidos. Catálogo sincronizado en Caja.`,
              });
            }}
          />
        </LazyModalErrorBoundary>
      )}

      {/* Ordenar Nombres con IA */}
      {features.aiCatalogTools && standardizeModalOpen && (
        <LazyModalErrorBoundary
          modalName="Ordenar Nombres con IA"
          onDismiss={() => setStandardizeModalOpen(false)}
          resetKey={standardizeModalOpen}
        >
          <DynamicStandardizeNamesModal
            open={true}
            allProducts={products ?? []}
            filteredProducts={filteredProducts}
            selectedProducts={selectedProducts}
            onClose={() => setStandardizeModalOpen(false)}
            onSaved={(updatedCount) => {
              setStandardizeModalOpen(false);
              clearSelection();
              setToast({
                type: "success",
                text: `Se estandarizaron ${updatedCount} ${updatedCount === 1 ? "nombre" : "nombres"} en Neon y Dexie.js.`,
              });
            }}
          />
        </LazyModalErrorBoundary>
      )}

      {/* Edición Masiva de Precios en Lote */}
      {bulkPriceModalOpen && (
        <LazyModalErrorBoundary
          modalName="Edición Masiva de Precios"
          onDismiss={() => setBulkPriceModalOpen(false)}
          resetKey={bulkPriceModalOpen}
        >
          <DynamicBulkPriceModal
            open={true}
            products={selectedProducts}
            onClose={() => setBulkPriceModalOpen(false)}
            onSaved={(updatedCount, summaryLabel) => {
              setBulkPriceModalOpen(false);
              clearSelection();
              setToast({
                type: "success",
                text: `Precios actualizados en lote (${updatedCount} ${updatedCount === 1 ? "producto" : "productos"}: ${summaryLabel}) y sincronizados en Caja.`,
              });
            }}
          />
        </LazyModalErrorBoundary>
      )}
    </>
  );
}
