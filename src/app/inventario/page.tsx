"use client";

import { useEffect } from "react";
import { BarcodeCameraScanner } from "@/components/barcode-camera-scanner";
import { FamilyMismatchModal } from "@/components/family-mismatch-modal";
import { useStoreConfig } from "@/components/store-config-provider";
import { InventoryDynamicModals } from "@/features/inventory/components/InventoryDynamicModals";
import { InventoryTable } from "@/features/inventory/components/InventoryTable";
import { InventoryToolbar } from "@/features/inventory/components/InventoryToolbar";
import { InventoryUtilityModals } from "@/features/inventory/components/InventoryUtilityModals";
import { PerishablesQuickPriceTable } from "@/features/inventory/components/PerishablesQuickPriceTable";
import { ProductFormModal } from "@/features/inventory/components/ProductFormModal";
import { useInventoryData } from "@/features/inventory/hooks/useInventoryData";
import { useProductForm } from "@/features/inventory/hooks/useProductForm";

export default function InventarioPage() {
  const { storeConfig, features, labels, moduleConfigs } = useStoreConfig();
  const data = useInventoryData({
    defaultDepartments: storeConfig.defaultDepartments,
  });
  const form = useProductForm({
    products: data.products,
    filterMode: data.filterMode,
    isOnline: data.isOnline,
    isEffectivelyOffline: data.isEffectivelyOffline,
    defaultTargetMarginPercent: moduleConfigs.defaultTargetMarginPercent,
    setToast: data.setToast,
  });

  // Si la pestaña Perecibles se desactiva mientras está abierta, volver a Activos
  const { filterMode, setFilterMode } = data;
  useEffect(() => {
    if (!features.perishablesQuickList && filterMode === "perishables") {
      setFilterMode("active");
    }
  }, [features.perishablesQuickList, filterMode, setFilterMode]);

  return (
    <div className="mx-auto max-w-[1600px] space-y-5 p-4 sm:p-6">
      <InventoryToolbar
        data={data}
        features={features}
        inventoryTitle={labels.inventoryTitle}
        onOpenCreateProduct={form.openCreateModal}
        onOpenInvoiceModal={(queuedInvoice) => {
          data.setActiveQueuedInvoice(queuedInvoice);
          data.setInvoiceModalOpen(true);
        }}
      />

      {features.perishablesQuickList && data.filterMode === "perishables" ? (
        <PerishablesQuickPriceTable
          data={data}
          onEditProduct={form.openEditModal}
        />
      ) : (
        <InventoryTable
          data={data}
          features={features}
          onEditProduct={form.openEditModal}
        />
      )}

      <ProductFormModal
        form={form}
        features={features}
        isOnline={data.isOnline}
        existingDepartments={data.existingDepartments}
        existingFamilies={data.existingFamilies}
        businessType={storeConfig.businessType}
        onOpenStockModal={data.openStockModal}
      />

      <InventoryUtilityModals data={data} />

      {features.familyPriceAlerts && (
        <FamilyMismatchModal
          open={data.familyMismatchModalOpen}
          mismatches={data.familyMismatches}
          isOnline={data.isOnline}
          onClose={() => data.setFamilyMismatchModalOpen(false)}
          onLeveled={(summaryText) => {
            data.setToast({
              type: "success",
              text: summaryText,
            });
          }}
        />
      )}

      <InventoryDynamicModals
        data={data}
        features={features}
        defaultTargetMarginPercent={moduleConfigs.defaultTargetMarginPercent}
        preloadInvoiceScanner={features.aiInvoiceScanner}
      />

      {features.barcodeCamera && (
        <BarcodeCameraScanner
          open={form.barcodeScannerOpen}
          title="Escanear Código de Barras"
          subtitle="Apunta al código EAN-13 del producto"
          onClose={() => form.setBarcodeScannerOpen(false)}
          onDetected={form.handleBarcodeScanned}
        />
      )}
    </div>
  );
}
