"use client";

import { BarcodeCameraScanner } from "@/components/barcode-camera-scanner";
import { FamilyMismatchModal } from "@/components/family-mismatch-modal";
import { InventoryDynamicModals } from "@/features/inventory/components/InventoryDynamicModals";
import { InventoryTable } from "@/features/inventory/components/InventoryTable";
import { InventoryToolbar } from "@/features/inventory/components/InventoryToolbar";
import { InventoryUtilityModals } from "@/features/inventory/components/InventoryUtilityModals";
import { PerishablesQuickPriceTable } from "@/features/inventory/components/PerishablesQuickPriceTable";
import { ProductFormModal } from "@/features/inventory/components/ProductFormModal";
import { useInventoryData } from "@/features/inventory/hooks/useInventoryData";
import { useProductForm } from "@/features/inventory/hooks/useProductForm";

export default function InventarioPage() {
  const data = useInventoryData();
  const form = useProductForm({
    products: data.products,
    filterMode: data.filterMode,
    isOnline: data.isOnline,
    isEffectivelyOffline: data.isEffectivelyOffline,
    setToast: data.setToast,
  });

  return (
    <div className="mx-auto max-w-[1600px] space-y-5 p-4 sm:p-6">
      <InventoryToolbar
        data={data}
        onOpenCreateProduct={form.openCreateModal}
        onOpenInvoiceModal={(queuedInvoice) => {
          data.setActiveQueuedInvoice(queuedInvoice);
          data.setInvoiceModalOpen(true);
        }}
      />

      {data.filterMode === "perishables" ? (
        <PerishablesQuickPriceTable
          data={data}
          onEditProduct={form.openEditModal}
        />
      ) : (
        <InventoryTable data={data} onEditProduct={form.openEditModal} />
      )}

      <ProductFormModal
        form={form}
        isOnline={data.isOnline}
        existingDepartments={data.existingDepartments}
        existingFamilies={data.existingFamilies}
        businessType="almacen"
        onOpenStockModal={data.openStockModal}
      />

      <InventoryUtilityModals data={data} />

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

      <InventoryDynamicModals data={data} preloadInvoiceScanner={true} />

      <BarcodeCameraScanner
        open={form.barcodeScannerOpen}
        title="Escanear Código de Barras"
        subtitle="Apunta al código EAN-13 del producto"
        onClose={() => form.setBarcodeScannerOpen(false)}
        onDetected={form.handleBarcodeScanned}
      />
    </div>
  );
}
