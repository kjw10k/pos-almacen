"use client";

import { useLiveQuery } from "dexie-react-hooks";
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  Banknote,
  BookUser,
  Check,
  CheckCircle2,
  ClipboardCopy,
  CreditCard,
  FileSpreadsheet,
  FileUp,
  Loader2,
  MessageCircle,
  Pencil,
  Phone,
  RefreshCw,
  Search,
  ShoppingBag,
  Trash2,
  UserPlus,
  WifiOff,
  X,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { useStoreConfig } from "@/components/store-config-provider";
import {
  CARD_TYPE_LABELS,
  formatCLP,
  formatDateTimeCL,
  type CardType,
} from "@/lib/currency";
import {
  getLocalStoreConfig,
  posDb,
  type LocalCreditCustomer,
} from "@/lib/offline/db";
import {
  INITIAL_SYNC_ENGINE_STATE,
  pullCatalogDelta,
  subscribeSyncEngine,
  type SyncEngineState,
} from "@/lib/offline/sync-engine";
import { generateUUID } from "@/lib/uuid";

interface CreditTransactionItem {
  id: number;
  productNameSnapshot: string;
  unitPriceGross: number;
  quantity: number;
  lineTotalGross: number;
}

interface CreditTransactionView {
  id: number;
  type: "charge" | "payment";
  amount: number;
  paymentMethod: "cash" | "card" | null;
  cardType: CardType | null;
  saleId: number | null;
  note: string | null;
  createdAt: string;
  items: CreditTransactionItem[];
}

interface CustomersApiResponse {
  customers: LocalCreditCustomer[];
  summary: {
    totalOutstanding: number;
    customersWithDebt: number;
    totalCustomers: number;
    paymentsTodayTotal: number;
  };
}

interface ImportDebtDraftRow {
  id: string;
  name: string;
  initialBalance: number;
  phone: string;
  notes: string;
}

type DebtFilter = "all" | "with_debt" | "clear";

function normalizeSearch(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

function parseIntegerCLP(raw: unknown): number {
  if (typeof raw === "number") {
    return Number.isFinite(raw) ? Math.max(0, Math.round(raw)) : 0;
  }
  const digits = String(raw ?? "").replace(/[^\d]/g, "");
  return digits ? Number.parseInt(digits, 10) : 0;
}

function getDebtTrafficLight(customer: LocalCreditCustomer): {
  label: string;
  dotClass: string;
  badgeClass: string;
} {
  if (customer.currentBalance <= 0) {
    return {
      label: "Al día",
      dotClass: "bg-emerald-500",
      badgeClass: "bg-emerald-100 text-emerald-800",
    };
  }
  const highRisk =
    (customer.creditLimit > 0 &&
      customer.currentBalance >= customer.creditLimit * 0.8) ||
    customer.currentBalance >= 50_000;
  if (highRisk) {
    return {
      label:
        customer.creditLimit > 0 &&
        customer.currentBalance >= customer.creditLimit
          ? "Tope superado"
          : "Deuda alta",
      dotClass: "bg-red-500",
      badgeClass: "bg-red-100 text-red-800",
    };
  }
  return {
    label: "Con saldo",
    dotClass: "bg-amber-500",
    badgeClass: "bg-amber-100 text-amber-900",
  };
}

/**
 * Parsea una lista pegada desde cuaderno/WhatsApp/Excel (una línea por cliente):
 * Soporta:
 * - "Juan Pérez, 12500, +56912345678, Vecino pasaje 3"
 * - "Juan Pérez; 12.500; +56912345678"
 * - "Juan Pérez \t 12500"
 * - "Juan Pérez $12.500"
 */
function parsePastedDebtsText(rawText: string): ImportDebtDraftRow[] {
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  const out: ImportDebtDraftRow[] = [];

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    // Ignorar posible fila de encabezado
    const normLine = normalizeSearch(line);
    if (
      i === 0 &&
      normLine.includes("nombre") &&
      (normLine.includes("monto") || normLine.includes("deuda"))
    ) {
      continue;
    }

    let name = "";
    let amount = 0;
    let phone = "";
    let notes = "";

    const delimiter = line.includes("\t")
      ? "\t"
      : line.includes(";")
        ? ";"
        : line.includes(",")
          ? ","
          : null;

    if (delimiter) {
      const parts = line.split(delimiter).map((p) => p.trim());
      name = parts[0] ?? "";
      amount = parseIntegerCLP(parts[1] ?? "0");
      phone = parts[2] ?? "";
      notes = parts.slice(3).join(" ").trim();
    } else {
      // Formato libre: "Doña María $15.000" o "Pedro Soto 8500"
      const m = line.match(/^(.+?)\s+\$?\s*([\d.]+)\s*(.*)$/);
      if (m) {
        name = m[1].trim();
        amount = parseIntegerCLP(m[2]);
        const rest = m[3].trim();
        if (/^[+\d\s-]{8,}$/.test(rest)) {
          phone = rest;
        } else {
          notes = rest;
        }
      } else {
        name = line;
      }
    }

    if (name.trim().length > 0) {
      out.push({
        id: `paste-${i}-${generateUUID().slice(0, 6)}`,
        name: name.slice(0, 120),
        initialBalance: amount,
        phone: phone.slice(0, 40),
        notes: notes.slice(0, 260),
      });
    }
  }

  return out;
}

function buildWhatsAppSummaryMessage(params: {
  storeName: string;
  customer: LocalCreditCustomer;
  transactions: CreditTransactionView[];
}): string {
  const { storeName, customer, transactions } = params;
  const todayFormatted = new Intl.DateTimeFormat("es-CL", {
    dateStyle: "short",
    timeZone: "America/Santiago",
  }).format(new Date());

  const lines: string[] = [
    `Hola ${customer.name} 👋`,
    `Te comparto el resumen actualizado de tu cuenta en *${storeName}* (al ${todayFormatted}):`,
    "",
  ];

  // Mostrar últimos movimientos relevantes (hasta 10)
  const recent = transactions.slice(0, 10);
  if (recent.length > 0) {
    lines.push("*Últimos movimientos:*");
    for (const tx of recent) {
      const dateLabel = new Intl.DateTimeFormat("es-CL", {
        day: "2-digit",
        month: "2-digit",
        timeZone: "America/Santiago",
      }).format(new Date(tx.createdAt));

      if (tx.type === "charge") {
        lines.push(`• ${dateLabel} — Compra fiada: +${formatCLP(tx.amount)}`);
        if (tx.items.length > 0) {
          for (const item of tx.items.slice(0, 8)) {
            const qtyLabel = Number.isInteger(item.quantity)
              ? `${item.quantity}x`
              : `${item.quantity.toLocaleString("es-CL", { maximumFractionDigits: 3 })} kg`;
            lines.push(
              `   ◦ ${qtyLabel} ${item.productNameSnapshot} (${formatCLP(item.lineTotalGross)})`
            );
          }
          if (tx.items.length > 8) {
            lines.push(`   ◦ ... y ${tx.items.length - 8} producto(s) más`);
          }
        } else if (tx.note) {
          lines.push(`   ◦ ${tx.note}`);
        }
      } else {
        const payLabel =
          tx.paymentMethod === "card"
            ? `Tarjeta${tx.cardType ? ` ${CARD_TYPE_LABELS[tx.cardType]}` : ""}`
            : "Efectivo";
        lines.push(
          `• ${dateLabel} — Abono (${payLabel}): -${formatCLP(tx.amount)}`
        );
      }
    }
    lines.push("");
  }

  lines.push(`*Saldo total pendiente: ${formatCLP(customer.currentBalance)}*`);
  lines.push("¡Muchas gracias por preferir nuestro almacén! 🙏");

  return lines.join("\n");
}

function cleanWhatsAppPhone(phone: string | null): string | null {
  if (!phone) return null;
  const digits = phone.replace(/[^\d]/g, "");
  if (digits.length < 8) return null;
  if (digits.startsWith("56")) return digits;
  if (digits.length === 9 && digits.startsWith("9")) return `56${digits}`;
  if (digits.length === 8) return `569${digits}`;
  return digits;
}

export default function FiadosPage() {
  const router = useRouter();
  const { features, isLoaded } = useStoreConfig();
  const [syncState, setSyncState] = useState<SyncEngineState>(
    INITIAL_SYNC_ENGINE_STATE
  );
  const [customers, setCustomers] = useState<LocalCreditCustomer[]>([]);
  const [summary, setSummary] = useState({
    totalOutstanding: 0,
    customersWithDebt: 0,
    totalCustomers: 0,
    paymentsTodayTotal: 0,
  });
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [debtFilter, setDebtFilter] = useState<DebtFilter>("all");
  const [toast, setToast] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  // Cliente seleccionado + historial detallado
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [transactions, setTransactions] = useState<CreditTransactionView[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [copiedWhatsApp, setCopiedWhatsApp] = useState(false);

  // Modal Nuevo / Editar cliente
  const [customerModalOpen, setCustomerModalOpen] = useState(false);
  const [editingCustomer, setEditingCustomer] =
    useState<LocalCreditCustomer | null>(null);
  const [formName, setFormName] = useState("");
  const [formPhone, setFormPhone] = useState("");
  const [formNotes, setFormNotes] = useState("");
  const [formCreditLimit, setFormCreditLimit] = useState("");
  const [formInitialBalance, setFormInitialBalance] = useState("");
  const [savingCustomer, setSavingCustomer] = useState(false);

  // Modal Registrar Abono / Pago
  const [paymentModalOpen, setPaymentModalOpen] = useState(false);
  const [payAmountInput, setPayAmountInput] = useState("");
  const [payMethod, setPayMethod] = useState<"cash" | "card">("cash");
  const [payCardType, setPayCardType] = useState<CardType>("debit");
  const [payNote, setPayNote] = useState("");
  const [savingPayment, setSavingPayment] = useState(false);

  // Modal Importar Deudas / Clientes (CSV/Excel o Pegar lista)
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [importTab, setImportTab] = useState<"paste" | "file">("paste");
  const [pasteInput, setPasteInput] = useState("");
  const [importRows, setImportRows] = useState<ImportDebtDraftRow[]>([]);
  const [importingDebts, setImportingDebts] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    return subscribeSyncEngine(setSyncState);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 4500);
    return () => clearTimeout(t);
  }, [toast]);

  const localStore = useLiveQuery(async () => getLocalStoreConfig(), []);
  const localDexieCustomers = useLiveQuery(async () => {
    const all = await posDb.creditCustomers.toArray();
    return all
      .filter((c) => c.isActive)
      .sort(
        (a, b) =>
          b.currentBalance - a.currentBalance ||
          a.name.localeCompare(b.name, "es-CL")
      );
  }, []);

  const fetchCustomers = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/credit-customers", { cache: "no-store" });
      if (!res.ok) throw new Error("Error al cargar fiados");
      const data = (await res.json()) as CustomersApiResponse;
      setCustomers(data.customers);
      setSummary(data.summary);

      // Espejo local en Dexie.js para uso 100% offline en /caja
      await posDb.creditCustomers.bulkPut(
        data.customers.map((c) => ({ ...c, isPendingSync: false }))
      );
    } catch {
      // Fallback offline desde Dexie.js
      if (localDexieCustomers) {
        setCustomers(localDexieCustomers);
        setSummary({
          totalOutstanding: localDexieCustomers.reduce(
            (sum, c) => sum + c.currentBalance,
            0
          ),
          customersWithDebt: localDexieCustomers.filter(
            (c) => c.currentBalance > 0
          ).length,
          totalCustomers: localDexieCustomers.length,
          paymentsTodayTotal: 0,
        });
      }
    } finally {
      setLoading(false);
    }
  }, [localDexieCustomers]);

  useEffect(() => {
    if (isLoaded && !features.fiados) {
      router.replace("/caja");
    }
  }, [isLoaded, features.fiados, router]);

  useEffect(() => {
    if (!isLoaded || !features.fiados) return;
    void fetchCustomers();
  }, [isLoaded, features.fiados, fetchCustomers]);

  const fetchCustomerHistory = useCallback(async (customerId: string) => {
    setLoadingHistory(true);
    try {
      const res = await fetch(`/api/credit-customers/${customerId}`, {
        cache: "no-store",
      });
      if (!res.ok) throw new Error("No se pudo cargar historial");
      const data = (await res.json()) as {
        customer: LocalCreditCustomer;
        transactions: CreditTransactionView[];
      };
      setTransactions(data.transactions);
      setCustomers((prev) =>
        prev.map((c) => (c.id === data.customer.id ? data.customer : c))
      );
    } catch {
      setTransactions([]);
    } finally {
      setLoadingHistory(false);
    }
  }, []);

  useEffect(() => {
    if (!isLoaded || !features.fiados) return;
    if (selectedId) {
      void fetchCustomerHistory(selectedId);
    } else {
      setTransactions([]);
    }
  }, [isLoaded, features.fiados, selectedId, fetchCustomerHistory]);

  const filteredCustomers = useMemo(() => {
    const q = normalizeSearch(search);
    return customers.filter((c) => {
      if (debtFilter === "with_debt" && c.currentBalance <= 0) return false;
      if (debtFilter === "clear" && c.currentBalance > 0) return false;
      if (!q) return true;
      return (
        normalizeSearch(c.name).includes(q) ||
        (c.phone !== null && c.phone.toLowerCase().includes(q)) ||
        (c.notes !== null && normalizeSearch(c.notes).includes(q))
      );
    });
  }, [customers, search, debtFilter]);

  const selectedCustomer = useMemo(
    () => customers.find((c) => c.id === selectedId) ?? null,
    [customers, selectedId]
  );

  // Seleccionar automáticamente el primer cliente si ninguno está seleccionado en escritorio
  useEffect(() => {
    if (!selectedId && filteredCustomers.length > 0) {
      setSelectedId(filteredCustomers[0].id);
    }
  }, [selectedId, filteredCustomers]);

  function openNewCustomerModal() {
    setEditingCustomer(null);
    setFormName("");
    setFormPhone("");
    setFormNotes("");
    setFormCreditLimit("");
    setFormInitialBalance("");
    setCustomerModalOpen(true);
  }

  function openEditCustomerModal(customer: LocalCreditCustomer) {
    setEditingCustomer(customer);
    setFormName(customer.name);
    setFormPhone(customer.phone ?? "");
    setFormNotes(customer.notes ?? "");
    setFormCreditLimit(
      customer.creditLimit > 0 ? String(customer.creditLimit) : ""
    );
    setFormInitialBalance("");
    setCustomerModalOpen(true);
  }

  async function handleSaveCustomer(e: FormEvent) {
    e.preventDefault();
    if (!formName.trim()) return;

    setSavingCustomer(true);
    try {
      const creditLimit = parseIntegerCLP(formCreditLimit);
      const initialBalance = parseIntegerCLP(formInitialBalance);

      const url = editingCustomer
        ? `/api/credit-customers/${editingCustomer.id}`
        : "/api/credit-customers";
      const method = editingCustomer ? "PATCH" : "POST";

      const res = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: formName.trim(),
          phone: formPhone.trim() || null,
          notes: formNotes.trim() || null,
          creditLimit,
          ...(editingCustomer ? {} : { initialBalance }),
        }),
      });

      const body = (await res.json().catch(() => null)) as
        | { customer: LocalCreditCustomer }
        | { error?: string }
        | null;

      if (!res.ok || !body || !("customer" in body)) {
        setToast({
          type: "error",
          text:
            (body && "error" in body && body.error) ||
            "No fue posible guardar el cliente.",
        });
        return;
      }

      await fetchCustomers();
      setSelectedId(body.customer.id);
      if (editingCustomer) {
        await fetchCustomerHistory(body.customer.id);
      }
      setCustomerModalOpen(false);
      setToast({
        type: "success",
        text: editingCustomer
          ? `Datos de "${body.customer.name}" actualizados.`
          : `Cliente "${body.customer.name}" agregado al Cuaderno de Fiados.`,
      });
    } finally {
      setSavingCustomer(false);
    }
  }

  function openPaymentModal() {
    if (!selectedCustomer || selectedCustomer.currentBalance <= 0) return;
    setPayAmountInput(String(selectedCustomer.currentBalance));
    setPayMethod("cash");
    setPayCardType("debit");
    setPayNote("");
    setPaymentModalOpen(true);
  }

  async function handleConfirmPayment(e: FormEvent) {
    e.preventDefault();
    if (!selectedCustomer) return;

    const amount = parseIntegerCLP(payAmountInput);
    if (amount <= 0 || amount > selectedCustomer.currentBalance) {
      setToast({
        type: "error",
        text: `Ingresa un abono entre $1 y ${formatCLP(selectedCustomer.currentBalance)}.`,
      });
      return;
    }

    setSavingPayment(true);
    try {
      const res = await fetch(
        `/api/credit-customers/${selectedCustomer.id}/payment`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            amount,
            paymentMethod: payMethod,
            cardType: payMethod === "card" ? payCardType : null,
            note: payNote.trim() || null,
          }),
        }
      );

      const body = (await res.json().catch(() => null)) as
        | { customer: LocalCreditCustomer }
        | { error?: string }
        | null;

      if (!res.ok || !body || !("customer" in body)) {
        setToast({
          type: "error",
          text:
            (body && "error" in body && body.error) ||
            "No fue posible registrar el abono.",
        });
        return;
      }

      setPaymentModalOpen(false);
      await fetchCustomers();
      await fetchCustomerHistory(selectedCustomer.id);
      void pullCatalogDelta();

      setToast({
        type: "success",
        text: `Abono de ${formatCLP(amount)} (${payMethod === "cash" ? "Efectivo" : `Tarjeta ${CARD_TYPE_LABELS[payCardType]}`}) registrado para ${selectedCustomer.name} y sumado a la Caja del Día.`,
      });
    } finally {
      setSavingPayment(false);
    }
  }

  async function handleCopyWhatsApp() {
    if (!selectedCustomer) return;
    const text = buildWhatsAppSummaryMessage({
      storeName: localStore?.name ?? "Mi Almacén",
      customer: selectedCustomer,
      transactions,
    });

    try {
      await navigator.clipboard.writeText(text);
      setCopiedWhatsApp(true);
      setTimeout(() => setCopiedWhatsApp(false), 3000);
      setToast({
        type: "success",
        text: `Resumen de ${selectedCustomer.name} copiado. Pégalo directo en WhatsApp.`,
      });
    } catch {
      setToast({
        type: "error",
        text: "No se pudo copiar al portapapeles en este navegador.",
      });
    }
  }

  async function handleImportFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;

    try {
      const XLSX = await import("xlsx");
      const buf = await file.arrayBuffer();
      const wb = XLSX.read(buf, { type: "array" });
      const sheetName = wb.SheetNames[0];
      if (!sheetName) return;
      const jsonRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(
        wb.Sheets[sheetName],
        { defval: "" }
      );
      if (jsonRows.length === 0) return;

      const headers = Object.keys(jsonRows[0]);
      const findCol = (patterns: string[]) =>
        headers.find((h) =>
          patterns.some((p) => normalizeSearch(h).includes(p))
        ) ?? "";

      const nameCol =
        findCol(["nombre", "cliente", "persona", "name"]) || headers[0] || "";
      const amountCol =
        findCol(["monto", "deuda", "saldo", "fiado", "total", "amount"]) ||
        headers[1] ||
        "";
      const phoneCol = findCol(["telefono", "celular", "whatsapp", "fono", "phone"]);
      const noteCol = findCol(["nota", "observacion", "comentario", "direccion", "note"]);

      const parsed: ImportDebtDraftRow[] = [];
      for (let i = 0; i < jsonRows.length; i += 1) {
        const rec = jsonRows[i];
        const name = String(rec[nameCol] ?? "").trim();
        if (!name) continue;
        parsed.push({
          id: `file-${i}-${generateUUID().slice(0, 6)}`,
          name: name.slice(0, 120),
          initialBalance: amountCol ? parseIntegerCLP(rec[amountCol]) : 0,
          phone: phoneCol ? String(rec[phoneCol] ?? "").trim().slice(0, 40) : "",
          notes: noteCol ? String(rec[noteCol] ?? "").trim().slice(0, 260) : "",
        });
      }
      setImportRows(parsed);
    } catch {
      setToast({
        type: "error",
        text: "No se pudo leer el archivo Excel o CSV.",
      });
    }
  }

  async function handleConfirmImportDebts() {
    const valid = importRows.filter((r) => r.name.trim().length > 0);
    if (valid.length === 0) return;

    setImportingDebts(true);
    try {
      const res = await fetch("/api/credit-customers/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          rows: valid.map((r) => ({
            name: r.name.trim(),
            initialBalance: Math.max(0, Math.round(r.initialBalance)),
            phone: r.phone.trim() || null,
            notes: r.notes.trim() || null,
            creditLimit: 0,
          })),
        }),
      });

      const body = (await res.json().catch(() => null)) as
        | {
            createdCount: number;
            updatedCount: number;
            totalImportedDebt: number;
          }
        | { error?: string }
        | null;

      if (!res.ok || !body || !("createdCount" in body)) {
        setToast({
          type: "error",
          text:
            (body && "error" in body && body.error) ||
            "No fue posible importar los fiados.",
        });
        return;
      }

      setImportModalOpen(false);
      setPasteInput("");
      setImportRows([]);
      await fetchCustomers();
      void pullCatalogDelta();

      setToast({
        type: "success",
        text: `Importación lista: ${body.createdCount} clientes nuevos, ${body.updatedCount} actualizados (${formatCLP(body.totalImportedDebt)} en deudas iniciales).`,
      });
    } finally {
      setImportingDebts(false);
    }
  }

  const waHref = useMemo(() => {
    if (!selectedCustomer) return null;
    const cleanPhone = cleanWhatsAppPhone(selectedCustomer.phone);
    if (!cleanPhone) return null;
    const text = buildWhatsAppSummaryMessage({
      storeName: localStore?.name ?? "Mi Almacén",
      customer: selectedCustomer,
      transactions,
    });
    return `https://wa.me/${cleanPhone}?text=${encodeURIComponent(text)}`;
  }, [selectedCustomer, localStore, transactions]);

  if (isLoaded && !features.fiados) {
    return null;
  }

  return (
    <div className="mx-auto max-w-[1600px] space-y-5 p-4 sm:p-6">
      {/* Cabecera */}
      <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
        <h1 className="flex items-center gap-2.5 text-3xl font-black tracking-tight text-slate-900">
          <BookUser className="h-7 w-7 text-amber-600" />
          Fiados
        </h1>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={!syncState.isOnline}
            onClick={() => {
              setImportTab("paste");
              setPasteInput("");
              setImportRows([]);
              setImportModalOpen(true);
            }}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-bold text-slate-800 hover:border-amber-500 hover:bg-amber-50 disabled:opacity-50"
          >
            <span aria-hidden="true">📥</span>
            Importar
          </button>

          <button
            type="button"
            disabled={!syncState.isOnline}
            onClick={openNewCustomerModal}
            className="inline-flex cursor-pointer items-center gap-2 rounded-xl bg-amber-600 px-5 py-2.5 text-sm font-black text-white shadow-sm hover:bg-amber-700 disabled:opacity-50"
          >
            <UserPlus className="h-4 w-4" />
            Nuevo Cliente
          </button>

          <button
            type="button"
            disabled={loading}
            onClick={() => void fetchCustomers()}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
          </button>
        </div>
      </div>

      {!syncState.isOnline && (
        <div className="flex items-center gap-2.5 rounded-xl border border-amber-300 bg-amber-50 px-4 py-2.5 text-sm font-semibold text-amber-950">
          <WifiOff className="h-4 w-4 shrink-0 text-amber-600" />
          <span>Sin internet — solo consulta (abonos requieren conexión)</span>
        </div>
      )}

      {toast && (
        <div
          className={`flex items-center justify-between gap-3 rounded-xl border px-4 py-3 text-sm font-bold ${
            toast.type === "success"
              ? "border-emerald-300 bg-emerald-50 text-emerald-900"
              : "border-red-300 bg-red-50 text-red-800"
          }`}
        >
          <span>{toast.text}</span>
          <button
            type="button"
            onClick={() => setToast(null)}
            className="cursor-pointer rounded p-1 hover:bg-black/5"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* KPIs */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-2xl border-2 border-amber-300 bg-amber-50/70 p-4 shadow-2xs">
          <div className="text-xs font-extrabold uppercase tracking-wide text-amber-900">
            Por Cobrar
          </div>
          <div className="mt-1 text-3xl font-black text-amber-950 tabular-nums">
            {formatCLP(summary.totalOutstanding)}
          </div>
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-2xs">
          <div className="text-xs font-extrabold uppercase tracking-wide text-slate-500">
            Con Deuda
          </div>
          <div className="mt-1 text-3xl font-black text-slate-900 tabular-nums">
            {summary.customersWithDebt}
          </div>
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-2xs">
          <div className="text-xs font-extrabold uppercase tracking-wide text-slate-500">
            Clientes
          </div>
          <div className="mt-1 text-3xl font-black text-slate-900 tabular-nums">
            {summary.totalCustomers}
          </div>
        </div>
        <div className="rounded-2xl border border-emerald-200 bg-emerald-50/70 p-4 shadow-2xs">
          <div className="text-xs font-extrabold uppercase tracking-wide text-emerald-900">
            Abonos Hoy
          </div>
          <div className="mt-1 text-3xl font-black text-emerald-800 tabular-nums">
            {formatCLP(summary.paymentsTodayTotal)}
          </div>
        </div>
      </div>

      {/* Layout principal 2 columnas: Lista de clientes + Ficha / Historial detallado */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Columna izquierda: buscador + lista con semáforo */}
        <section className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-2xs lg:col-span-5">
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Buscar cliente por nombre, teléfono o nota..."
              className="w-full rounded-xl border-2 border-slate-300 bg-slate-50 py-2.5 pr-3 pl-10 text-sm font-bold text-slate-900 focus:border-amber-600 focus:bg-white focus:outline-none"
            />
          </div>

          <div className="flex items-center gap-1.5">
            {(
              [
                { id: "all", label: `Todos (${customers.length})` },
                { id: "with_debt", label: `Con deuda (${summary.customersWithDebt})` },
                {
                  id: "clear",
                  label: `Al día (${customers.length - summary.customersWithDebt})`,
                },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setDebtFilter(tab.id)}
                className={`cursor-pointer rounded-lg px-3 py-1.5 text-xs font-extrabold transition-colors ${
                  debtFilter === tab.id
                    ? "bg-slate-900 text-white"
                    : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="max-h-[620px] space-y-2 overflow-y-auto pr-1">
            {loading && customers.length === 0 ? (
              <div className="py-12 text-center text-sm text-slate-400">
                Cargando clientes...
              </div>
            ) : filteredCustomers.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-300 p-8 text-center text-sm text-slate-500">
                No hay clientes que coincidan. Agrega uno con{" "}
                <strong>Nuevo Cliente</strong> o usa{" "}
                <strong>Importar Deudas / Clientes</strong>.
              </div>
            ) : (
              filteredCustomers.map((c) => {
                const light = getDebtTrafficLight(c);
                const isSelected = c.id === selectedId;
                return (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => setSelectedId(c.id)}
                    className={`flex w-full cursor-pointer items-center justify-between gap-3 rounded-xl border-2 p-3.5 text-left transition-colors ${
                      isSelected
                        ? "border-amber-500 bg-amber-50/70"
                        : "border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50"
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span
                          className={`h-2.5 w-2.5 shrink-0 rounded-full ${light.dotClass}`}
                          title={light.label}
                        />
                        <span className="truncate text-base font-extrabold text-slate-950">
                          {c.name}
                        </span>
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-500">
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-black ${light.badgeClass}`}
                        >
                          {light.label}
                        </span>
                        {c.phone && (
                          <span className="inline-flex items-center gap-0.5 font-mono">
                            <Phone className="h-3 w-3" />
                            {c.phone}
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="shrink-0 text-right tabular-nums">
                      <div
                        className={`text-xl font-black ${
                          c.currentBalance > 0
                            ? "text-slate-950"
                            : "text-emerald-700"
                        }`}
                      >
                        {formatCLP(c.currentBalance)}
                      </div>
                      {c.creditLimit > 0 && (
                        <div className="text-[10px] font-semibold text-slate-400">
                          Tope {formatCLP(c.creditLimit)}
                        </div>
                      )}
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </section>

        {/* Columna derecha: Ficha detallada + acciones + historial de compras y abonos */}
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs lg:col-span-7">
          {!selectedCustomer ? (
            <div className="flex h-full min-h-80 flex-col items-center justify-center text-center text-slate-400">
              <BookUser className="h-14 w-14 stroke-[1.5]" />
              <p className="mt-3 text-base font-bold text-slate-600">
                Selecciona un cliente para ver su cuenta detallada
              </p>
            </div>
          ) : (
            <div className="space-y-5">
              {/* Cabecera ficha cliente */}
              <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-200 pb-4">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-2xl font-black text-slate-950">
                      {selectedCustomer.name}
                    </h2>
                    <span
                      className={`rounded-full px-2.5 py-0.5 text-xs font-black ${getDebtTrafficLight(selectedCustomer).badgeClass}`}
                    >
                      {getDebtTrafficLight(selectedCustomer).label}
                    </span>
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-3 text-sm text-slate-600">
                    {selectedCustomer.phone && (
                      <span className="inline-flex items-center gap-1 font-mono font-semibold">
                        <Phone className="h-3.5 w-3.5 text-slate-400" />
                        {selectedCustomer.phone}
                      </span>
                    )}
                    {selectedCustomer.notes && (
                      <span className="text-slate-500">
                        • {selectedCustomer.notes}
                      </span>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-3">
                  <div className="text-right tabular-nums">
                    <div className="text-xs font-bold uppercase text-slate-500">
                      Saldo Pendiente
                    </div>
                    <div
                      className={`text-4xl font-black leading-none ${
                        selectedCustomer.currentBalance > 0
                          ? "text-amber-800"
                          : "text-emerald-700"
                      }`}
                    >
                      {formatCLP(selectedCustomer.currentBalance)}
                    </div>
                  </div>

                  <button
                    type="button"
                    disabled={!syncState.isOnline}
                    onClick={() => openEditCustomerModal(selectedCustomer)}
                    title="Editar datos o tope de crédito"
                    className="cursor-pointer rounded-xl border border-slate-200 p-2.5 text-slate-600 hover:bg-slate-100 disabled:opacity-50"
                  >
                    <Pencil className="h-4 w-4" />
                  </button>
                </div>
              </div>

              {/* Barra de acciones del cliente */}
              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  disabled={
                    !syncState.isOnline || selectedCustomer.currentBalance <= 0
                  }
                  onClick={openPaymentModal}
                  className="inline-flex cursor-pointer items-center gap-2 rounded-xl bg-emerald-600 px-5 py-3 text-sm font-black text-white shadow-sm hover:bg-emerald-700 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-500"
                >
                  <Banknote className="h-4 w-4" />
                  Registrar Abono / Pago
                </button>

                <button
                  type="button"
                  onClick={() => void handleCopyWhatsApp()}
                  className="inline-flex cursor-pointer items-center gap-2 rounded-xl border-2 border-emerald-600 bg-emerald-50 px-4 py-2.5 text-sm font-extrabold text-emerald-900 hover:bg-emerald-100"
                >
                  {copiedWhatsApp ? (
                    <Check className="h-4 w-4 text-emerald-700" />
                  ) : (
                    <ClipboardCopy className="h-4 w-4" />
                  )}
                  {copiedWhatsApp
                    ? "Copiado para WhatsApp"
                    : "Copiar resumen para WhatsApp"}
                </button>

                {waHref && (
                  <a
                    href={waHref}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm font-bold text-slate-700 hover:bg-slate-100"
                  >
                    <MessageCircle className="h-4 w-4 text-emerald-600" />
                    Abrir WhatsApp
                  </a>
                )}
              </div>

              {/* Historial detallado de qué productos llevó cada día + abonos */}
              <div>
                <h3 className="mb-3 flex items-center gap-2 text-sm font-extrabold uppercase tracking-wide text-slate-600">
                  <ShoppingBag className="h-4 w-4 text-amber-600" />
                  Historial Detallado de Compras y Abonos
                </h3>

                {loadingHistory ? (
                  <div className="flex items-center justify-center py-12 text-slate-400">
                    <Loader2 className="h-6 w-6 animate-spin" />
                  </div>
                ) : transactions.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-slate-200 py-10 text-center text-sm text-slate-400">
                    Sin movimientos registrados todavía.
                  </div>
                ) : (
                  <div className="max-h-[460px] space-y-3 overflow-y-auto pr-1">
                    {transactions.map((tx) => (
                      <div
                        key={tx.id}
                        className={`rounded-xl border p-3.5 ${
                          tx.type === "payment"
                            ? "border-emerald-200 bg-emerald-50/60"
                            : "border-slate-200 bg-slate-50/70"
                        }`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span
                              className={`flex h-7 w-7 items-center justify-center rounded-lg ${
                                tx.type === "payment"
                                  ? "bg-emerald-600 text-white"
                                  : "bg-amber-100 text-amber-900"
                              }`}
                            >
                              {tx.type === "payment" ? (
                                <ArrowDownLeft className="h-4 w-4" />
                              ) : (
                                <ArrowUpRight className="h-4 w-4" />
                              )}
                            </span>
                            <div>
                              <div className="text-sm font-black text-slate-900">
                                {tx.type === "payment"
                                  ? `Abono / Pago (${
                                      tx.paymentMethod === "card"
                                        ? `Tarjeta ${CARD_TYPE_LABELS[tx.cardType ?? "debit"]}`
                                        : "Efectivo"
                                    })`
                                  : tx.saleId
                                    ? `Compra Fiada #${tx.saleId}`
                                    : "Cargo a Cuenta"}
                              </div>
                              <div className="text-xs text-slate-500">
                                {formatDateTimeCL(tx.createdAt)}
                                {tx.note ? ` · ${tx.note}` : ""}
                              </div>
                            </div>
                          </div>

                          <div
                            className={`text-lg font-black tabular-nums ${
                              tx.type === "payment"
                                ? "text-emerald-700"
                                : "text-amber-900"
                            }`}
                          >
                            {tx.type === "payment" ? "−" : "+"}
                            {formatCLP(tx.amount)}
                          </div>
                        </div>

                        {tx.items.length > 0 && (
                          <div className="mt-2.5 rounded-lg border border-slate-200 bg-white p-2.5 text-xs">
                            <div className="mb-1 text-[10px] font-extrabold uppercase tracking-wide text-slate-400">
                              Productos que llevó:
                            </div>
                            <ul className="divide-y divide-slate-100">
                              {tx.items.map((item) => (
                                <li
                                  key={item.id}
                                  className="flex items-center justify-between gap-2 py-1"
                                >
                                  <span className="font-semibold text-slate-800">
                                    <span className="mr-1.5 font-black text-slate-500 tabular-nums">
                                      {Number.isInteger(item.quantity)
                                        ? `${item.quantity}x`
                                        : `${item.quantity.toLocaleString("es-CL", { maximumFractionDigits: 3 })} kg`}
                                    </span>
                                    {item.productNameSnapshot}
                                  </span>
                                  <span className="font-bold text-slate-900 tabular-nums">
                                    {formatCLP(item.lineTotalGross)}
                                  </span>
                                </li>
                              ))}
                            </ul>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </section>
      </div>

      {/* MODAL 1: Nuevo / Editar Cliente */}
      {customerModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-[1px]">
          <div className="w-full max-w-md rounded-2xl bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
              <h2 className="text-base font-black text-slate-900">
                {editingCustomer ? "Editar Cliente Fiado" : "Nuevo Cliente Fiado"}
              </h2>
              <button
                type="button"
                onClick={() => setCustomerModalOpen(false)}
                className="cursor-pointer rounded-lg p-1 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleSaveCustomer} className="space-y-4 p-5">
              <div>
                <label className="mb-1 block text-xs font-bold text-slate-700">
                  Nombre del Cliente *
                </label>
                <input
                  type="text"
                  required
                  value={formName}
                  onChange={(e) => setFormName(e.target.value)}
                  placeholder="Ej. Sra. Rosa González"
                  className="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm font-bold text-slate-900 focus:border-amber-600 focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-bold text-slate-700">
                    Teléfono / WhatsApp
                  </label>
                  <input
                    type="text"
                    value={formPhone}
                    onChange={(e) => setFormPhone(e.target.value)}
                    placeholder="+56 9 1234 5678"
                    className="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm font-mono text-slate-900 focus:border-amber-600 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-xs font-bold text-slate-700">
                    Tope de Fiado ($ opcional)
                  </label>
                  <input
                    type="text"
                    inputMode="numeric"
                    value={formCreditLimit}
                    onChange={(e) =>
                      setFormCreditLimit(e.target.value.replace(/[^\d]/g, ""))
                    }
                    placeholder="Ej. 30000"
                    className="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-right text-sm font-bold tabular-nums focus:border-amber-600 focus:outline-none"
                  />
                </div>
              </div>

              {!editingCustomer && (
                <div>
                  <label className="mb-1 block text-xs font-bold text-slate-700">
                    Deuda Inicial del Cuaderno ($ CLP, opcional)
                  </label>
                  <input
                    type="text"
                    inputMode="numeric"
                    value={formInitialBalance}
                    onChange={(e) =>
                      setFormInitialBalance(e.target.value.replace(/[^\d]/g, ""))
                    }
                    placeholder="0"
                    className="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-right text-sm font-black tabular-nums focus:border-amber-600 focus:outline-none"
                  />
                </div>
              )}

              <div>
                <label className="mb-1 block text-xs font-bold text-slate-700">
                  Nota / Referencia (dirección, pasaje, familia)
                </label>
                <input
                  type="text"
                  value={formNotes}
                  onChange={(e) => setFormNotes(e.target.value)}
                  placeholder="Ej. Casa esquina pasaje Los Aromos"
                  className="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm text-slate-900 focus:border-amber-600 focus:outline-none"
                />
              </div>

              <div className="flex justify-end gap-2 border-t border-slate-200 pt-4">
                <button
                  type="button"
                  onClick={() => setCustomerModalOpen(false)}
                  className="cursor-pointer rounded-xl border border-slate-300 px-4 py-2 text-sm font-bold text-slate-700 hover:bg-slate-50"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={savingCustomer}
                  className="cursor-pointer rounded-xl bg-amber-600 px-5 py-2 text-sm font-black text-white hover:bg-amber-700 disabled:opacity-50"
                >
                  {savingCustomer ? "Guardando..." : "Guardar Cliente"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 2: Registrar Abono / Pago */}
      {paymentModalOpen && selectedCustomer && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-[1px]">
          <div className="w-full max-w-md rounded-2xl bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 bg-emerald-700 px-5 py-4 text-white">
              <div>
                <h2 className="text-base font-black">Registrar Abono / Pago</h2>
                <p className="text-xs text-emerald-100">
                  {selectedCustomer.name} · Deuda actual:{" "}
                  {formatCLP(selectedCustomer.currentBalance)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPaymentModalOpen(false)}
                className="cursor-pointer rounded-lg p-1 text-emerald-100 hover:bg-emerald-800"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleConfirmPayment} className="space-y-4 p-5">
              <div>
                <label className="mb-1.5 block text-xs font-bold uppercase text-slate-600">
                  Monto que abona ($ CLP)
                </label>
                <div className="relative">
                  <span className="pointer-events-none absolute top-1/2 left-4 -translate-y-1/2 text-2xl font-black text-slate-400">
                    $
                  </span>
                  <input
                    type="text"
                    inputMode="numeric"
                    required
                    value={payAmountInput}
                    onChange={(e) =>
                      setPayAmountInput(e.target.value.replace(/[^\d]/g, ""))
                    }
                    className="h-14 w-full rounded-xl border-2 border-emerald-500 pr-4 pl-10 text-right text-2xl font-black text-slate-950 tabular-nums focus:outline-none"
                  />
                </div>
                <div className="mt-2 grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      setPayAmountInput(String(selectedCustomer.currentBalance))
                    }
                    className="cursor-pointer rounded-lg border border-emerald-300 bg-emerald-50 py-1.5 text-xs font-black text-emerald-900 hover:bg-emerald-100"
                  >
                    Pago Total ({formatCLP(selectedCustomer.currentBalance)})
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setPayAmountInput(
                        String(Math.max(1, Math.round(selectedCustomer.currentBalance / 2)))
                      )
                    }
                    className="cursor-pointer rounded-lg border border-slate-300 bg-slate-50 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-100"
                  >
                    Mitad (
                    {formatCLP(Math.round(selectedCustomer.currentBalance / 2))})
                  </button>
                </div>
              </div>

              <div>
                <label className="mb-1.5 block text-xs font-bold uppercase text-slate-600">
                  Medio de pago (suma a Caja del Día)
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setPayMethod("cash")}
                    className={`flex h-12 cursor-pointer items-center justify-center gap-2 rounded-xl border-2 text-sm font-black ${
                      payMethod === "cash"
                        ? "border-emerald-600 bg-emerald-600 text-white"
                        : "border-slate-300 bg-white text-slate-700"
                    }`}
                  >
                    <Banknote className="h-4 w-4" />
                    Efectivo
                  </button>
                  <button
                    type="button"
                    onClick={() => setPayMethod("card")}
                    className={`flex h-12 cursor-pointer items-center justify-center gap-2 rounded-xl border-2 text-sm font-black ${
                      payMethod === "card"
                        ? "border-slate-900 bg-slate-900 text-white"
                        : "border-slate-300 bg-white text-slate-700"
                    }`}
                  >
                    <CreditCard className="h-4 w-4" />
                    Tarjeta
                  </button>
                </div>

                {payMethod === "card" && (
                  <div className="mt-2 grid grid-cols-2 gap-2">
                    {(["debit", "credit"] as const).map((ct) => (
                      <button
                        key={ct}
                        type="button"
                        onClick={() => setPayCardType(ct)}
                        className={`cursor-pointer rounded-lg border py-1.5 text-xs font-extrabold ${
                          payCardType === ct
                            ? "border-slate-900 bg-slate-900 text-white"
                            : "border-slate-300 bg-white text-slate-700"
                        }`}
                      >
                        {CARD_TYPE_LABELS[ct]}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div>
                <label className="mb-1 block text-xs font-bold text-slate-700">
                  Observación (opcional)
                </label>
                <input
                  type="text"
                  value={payNote}
                  onChange={(e) => setPayNote(e.target.value)}
                  placeholder="Ej. Abono quincena"
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
                />
              </div>

              <div className="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs font-bold text-slate-700">
                Saldo restante después del abono:{" "}
                <strong className="text-base text-slate-950 tabular-nums">
                  {formatCLP(
                    Math.max(
                      0,
                      selectedCustomer.currentBalance -
                        parseIntegerCLP(payAmountInput)
                    )
                  )}
                </strong>
              </div>

              <div className="flex justify-end gap-2 border-t border-slate-200 pt-3">
                <button
                  type="button"
                  onClick={() => setPaymentModalOpen(false)}
                  className="cursor-pointer rounded-xl border border-slate-300 px-4 py-2.5 text-sm font-bold text-slate-700"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={savingPayment}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-emerald-600 px-5 py-2.5 text-sm font-black text-white hover:bg-emerald-700 disabled:opacity-50"
                >
                  <CheckCircle2 className="h-4 w-4" />
                  {savingPayment ? "Registrando..." : "Confirmar Abono"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 3: Importador de Fiados Iniciales (CSV/Excel o Pegar lista simple) */}
      {importModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4 backdrop-blur-[2px]">
          <div className="flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 bg-slate-900 px-5 py-4 text-white">
              <div className="flex items-center gap-2.5">
                <FileSpreadsheet className="h-5 w-5 text-amber-400" />
                <div>
                  <h2 className="text-base font-black">
                    Importar Deudas / Clientes del Cuaderno
                  </h2>
                  <p className="text-xs text-slate-300">
                    Pega tu lista actual o sube un Excel / CSV (Nombre, Monto
                    Adeudado, Teléfono, Nota)
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setImportModalOpen(false)}
                className="cursor-pointer rounded-lg p-1.5 text-slate-300 hover:bg-slate-800"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="flex-1 space-y-4 overflow-y-auto p-5">
              <div className="grid grid-cols-2 gap-2 rounded-xl bg-slate-100 p-1">
                <button
                  type="button"
                  onClick={() => setImportTab("paste")}
                  className={`cursor-pointer rounded-lg py-2 text-xs font-black ${
                    importTab === "paste"
                      ? "bg-slate-900 text-white"
                      : "text-slate-600"
                  }`}
                >
                  📋 Pegar Lista Simple
                </button>
                <button
                  type="button"
                  onClick={() => setImportTab("file")}
                  className={`cursor-pointer rounded-lg py-2 text-xs font-black ${
                    importTab === "file"
                      ? "bg-slate-900 text-white"
                      : "text-slate-600"
                  }`}
                >
                  📄 Subir Excel / CSV
                </button>
              </div>

              {importTab === "paste" ? (
                <div className="space-y-2">
                  <label className="block text-xs font-bold text-slate-700">
                    Escribe o pega una persona por línea (Nombre, Monto,
                    Teléfono, Nota):
                  </label>
                  <textarea
                    rows={5}
                    value={pasteInput}
                    onChange={(e) => {
                      const val = e.target.value;
                      setPasteInput(val);
                      setImportRows(parsePastedDebtsText(val));
                    }}
                    placeholder={
                      "Juan Pérez, 12500, +56912345678, Vecino pasaje 3\nSra. María, 8400, , Pan y abarrotes\nDon Pedro 15000"
                    }
                    className="w-full rounded-xl border border-slate-300 p-3 font-mono text-xs text-slate-900 focus:border-amber-600 focus:outline-none"
                  />
                </div>
              ) : (
                <div className="flex flex-col items-center justify-center rounded-xl border-2 border-dashed border-slate-300 bg-slate-50 p-6 text-center">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".xlsx,.xls,.csv,text/csv"
                    onChange={(e) => void handleImportFile(e)}
                    className="hidden"
                  />
                  <FileUp className="h-8 w-8 text-amber-600" />
                  <p className="mt-2 text-sm font-bold text-slate-800">
                    Sube un archivo .xlsx o .csv con columnas Nombre, Monto,
                    Teléfono y Nota
                  </p>
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="mt-3 cursor-pointer rounded-xl bg-slate-900 px-4 py-2 text-xs font-black text-white hover:bg-slate-800"
                  >
                    Elegir Archivo
                  </button>
                </div>
              )}

              {importRows.length > 0 && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between text-xs font-extrabold text-slate-700">
                    <span>
                      Vista previa ({importRows.length}{" "}
                      {importRows.length === 1 ? "cliente" : "clientes"})
                    </span>
                    <span className="text-amber-800 tabular-nums">
                      Total deuda a cargar:{" "}
                      {formatCLP(
                        importRows.reduce((s, r) => s + r.initialBalance, 0)
                      )}
                    </span>
                  </div>
                  <div className="max-h-60 overflow-auto rounded-xl border border-slate-200">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-slate-50 text-slate-500">
                        <tr>
                          <th className="px-3 py-2">Nombre</th>
                          <th className="px-3 py-2 text-right">Deuda ($)</th>
                          <th className="px-3 py-2">Teléfono</th>
                          <th className="px-3 py-2">Nota</th>
                          <th className="w-8 px-2 py-2" />
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {importRows.map((row) => (
                          <tr key={row.id}>
                            <td className="px-2 py-1.5">
                              <input
                                type="text"
                                value={row.name}
                                onChange={(e) =>
                                  setImportRows((prev) =>
                                    prev.map((r) =>
                                      r.id === row.id
                                        ? { ...r, name: e.target.value }
                                        : r
                                    )
                                  )
                                }
                                className="w-full rounded border border-slate-200 px-2 py-1 font-bold"
                              />
                            </td>
                            <td className="w-28 px-2 py-1.5 text-right">
                              <input
                                type="text"
                                inputMode="numeric"
                                value={String(row.initialBalance)}
                                onChange={(e) =>
                                  setImportRows((prev) =>
                                    prev.map((r) =>
                                      r.id === row.id
                                        ? {
                                            ...r,
                                            initialBalance: parseIntegerCLP(
                                              e.target.value
                                            ),
                                          }
                                        : r
                                    )
                                  )
                                }
                                className="w-24 rounded border border-slate-200 px-2 py-1 text-right font-black tabular-nums"
                              />
                            </td>
                            <td className="px-2 py-1.5">
                              <input
                                type="text"
                                value={row.phone}
                                onChange={(e) =>
                                  setImportRows((prev) =>
                                    prev.map((r) =>
                                      r.id === row.id
                                        ? { ...r, phone: e.target.value }
                                        : r
                                    )
                                  )
                                }
                                className="w-full rounded border border-slate-200 px-2 py-1 font-mono"
                              />
                            </td>
                            <td className="px-2 py-1.5">
                              <input
                                type="text"
                                value={row.notes}
                                onChange={(e) =>
                                  setImportRows((prev) =>
                                    prev.map((r) =>
                                      r.id === row.id
                                        ? { ...r, notes: e.target.value }
                                        : r
                                    )
                                  )
                                }
                                className="w-full rounded border border-slate-200 px-2 py-1"
                              />
                            </td>
                            <td className="px-2 py-1.5 text-center">
                              <button
                                type="button"
                                onClick={() =>
                                  setImportRows((prev) =>
                                    prev.filter((r) => r.id !== row.id)
                                  )
                                }
                                className="cursor-pointer text-slate-400 hover:text-red-600"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3.5">
              <button
                type="button"
                onClick={() => setImportModalOpen(false)}
                className="cursor-pointer rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-bold text-slate-700"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={importingDebts || importRows.length === 0}
                onClick={() => void handleConfirmImportDebts()}
                className="inline-flex cursor-pointer items-center gap-2 rounded-xl bg-amber-600 px-5 py-2 text-sm font-black text-white hover:bg-amber-700 disabled:opacity-50"
              >
                {importingDebts && <Loader2 className="h-4 w-4 animate-spin" />}
                {importingDebts
                  ? "Importando..."
                  : `Importar ${importRows.length} Cliente(s)`}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
