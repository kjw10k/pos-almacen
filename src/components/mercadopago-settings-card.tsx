"use client";

import {
  AlertTriangle,
  CheckCircle2,
  CreditCard,
  KeyRound,
  Loader2,
  Power,
  RefreshCw,
  Search,
  ShieldCheck,
  Smartphone,
  Trash2,
} from "lucide-react";
import { useState } from "react";
import { saveLocalStoreConfig, type LocalStoreInfo } from "@/lib/offline/db";
import { pullCatalogDelta } from "@/lib/offline/sync-engine";

interface TerminalListItem {
  id: string;
  posId: string | null;
  storeId: string | null;
  externalPosId: string | null;
  operatingMode: string;
  status?: string | null;
}

interface MpFeedback {
  type: "success" | "error";
  text: string;
  detail?: string | null;
}

interface MercadoPagoSettingsCardProps {
  store: LocalStoreInfo | null;
  isOnline: boolean;
  onUpdated: (nextStore: LocalStoreInfo) => void;
}

export function MercadoPagoSettingsCard({
  store,
  isOnline,
  onUpdated,
}: MercadoPagoSettingsCardProps) {
  const hasSavedToken = Boolean(store?.mpHasAccessToken);
  const savedTerminalId = store?.mpTerminalId ?? null;
  const savedMode = store?.mpOperatingMode ?? null;

  const [replacingToken, setReplacingToken] = useState(false);
  const [tokenInput, setTokenInput] = useState("");
  const [searching, setSearching] = useState(false);
  const [terminals, setTerminals] = useState<TerminalListItem[]>([]);
  const [searchPerformed, setSearchPerformed] = useState(false);
  const [selectedTerminalId, setSelectedTerminalId] = useState<string>(
    savedTerminalId ?? ""
  );
  const [activatingMode, setActivatingMode] = useState<
    "PDV" | "STANDALONE" | null
  >(null);
  const [disconnecting, setDisconnecting] = useState(false);
  const [feedback, setFeedback] = useState<MpFeedback | null>(null);

  const showTokenInput = !hasSavedToken || replacingToken;

  function getSanitizedNewToken(): string | null {
    const cleaned = tokenInput
      .replace(/[\r\n\t]+/g, "")
      .trim()
      .replace(/^Bearer\s+/i, "")
      .trim();
    if (!cleaned || /[*•]/.test(cleaned)) return null;
    return cleaned;
  }

  async function syncStoreFieldsLocally(fields: {
    mpHasAccessToken: boolean;
    mpTerminalId: string | null;
    mpOperatingMode: "PDV" | "STANDALONE" | null;
  }) {
    if (store) {
      const nextStore: LocalStoreInfo = {
        ...store,
        mpHasAccessToken: fields.mpHasAccessToken,
        mpTerminalId: fields.mpTerminalId,
        mpOperatingMode: fields.mpOperatingMode,
      };
      await saveLocalStoreConfig(nextStore);
      onUpdated(nextStore);
    }
    void pullCatalogDelta();
  }

  async function handleSearchTerminals() {
    setFeedback(null);
    if (!isOnline) {
      setFeedback({
        type: "error",
        text: "Necesitas conexión a internet para buscar tus máquinas Point.",
      });
      return;
    }

    const cleanToken = getSanitizedNewToken();
    if (showTokenInput && !cleanToken && !hasSavedToken) {
      setFeedback({
        type: "error",
        text: "Pega primero tu Access Token de Producción de Mercado Pago.",
      });
      return;
    }

    setSearching(true);
    try {
      const res = await fetch("/api/mercadopago/terminals", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(cleanToken ? { accessToken: cleanToken } : {}),
      });
      const data = (await res.json().catch(() => null)) as
        | {
            terminals?: TerminalListItem[];
            error?: string;
            httpStatus?: number;
            code?: string;
            rawDetail?: string;
          }
        | null;

      if (!res.ok || !data || !Array.isArray(data.terminals)) {
        const meta = [
          data?.httpStatus ? `HTTP ${data.httpStatus}` : `HTTP ${res.status}`,
          data?.code ? `Código: ${data.code}` : null,
          data?.rawDetail && data.rawDetail !== data.error
            ? data.rawDetail
            : null,
        ]
          .filter(Boolean)
          .join(" · ");
        setFeedback({
          type: "error",
          text:
            data?.error ??
            "No fue posible obtener tus máquinas Point desde Mercado Pago.",
          detail: meta || null,
        });
        return;
      }

      setTerminals(data.terminals);
      setSearchPerformed(true);

      if (data.terminals.length === 0) {
        setFeedback({
          type: "error",
          text: "No se encontraron máquinas Point Smart vinculadas a esta cuenta de Mercado Pago.",
        });
      } else {
        const preferred =
          data.terminals.find((t) => t.id === savedTerminalId)?.id ??
          data.terminals[0].id;
        setSelectedTerminalId(preferred);
        setFeedback({
          type: "success",
          text: `Se ${data.terminals.length === 1 ? "encontró 1 máquina" : `encontraron ${data.terminals.length} máquinas`} Point. Elige tu terminal y actívala en Modo PDV.`,
        });
      }
    } catch {
      setFeedback({
        type: "error",
        text: "Error de red al consultar Mercado Pago.",
      });
    } finally {
      setSearching(false);
    }
  }

  async function handleSetTerminalMode(
    targetTerminalId: string,
    mode: "PDV" | "STANDALONE"
  ) {
    setFeedback(null);
    if (!isOnline) {
      setFeedback({
        type: "error",
        text: "Necesitas conexión a internet para cambiar el modo de la máquina Point.",
      });
      return;
    }

    if (!targetTerminalId.trim()) {
      setFeedback({
        type: "error",
        text: "Selecciona una máquina Point de la lista primero.",
      });
      return;
    }

    setActivatingMode(mode);
    try {
      const cleanToken = getSanitizedNewToken();
      const res = await fetch("/api/mercadopago/terminals", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          terminalId: targetTerminalId.trim(),
          operatingMode: mode,
          ...(cleanToken ? { accessToken: cleanToken } : {}),
        }),
      });

      const data = (await res.json().catch(() => null)) as
        | {
            ok?: boolean;
            mpHasAccessToken?: boolean;
            mpTerminalId?: string | null;
            mpOperatingMode?: "PDV" | "STANDALONE" | null;
            error?: string;
            httpStatus?: number;
            code?: string;
            rawDetail?: string;
          }
        | null;

      if (!res.ok || !data?.ok) {
        const meta = [
          data?.httpStatus ? `HTTP ${data.httpStatus}` : `HTTP ${res.status}`,
          data?.code ? `Código: ${data.code}` : null,
          data?.rawDetail && data.rawDetail !== data.error
            ? data.rawDetail
            : null,
        ]
          .filter(Boolean)
          .join(" · ");
        setFeedback({
          type: "error",
          text:
            data?.error ??
            "No fue posible actualizar el modo de operación en Mercado Pago.",
          detail: meta || null,
        });
        return;
      }

      // Nunca mantener el token en memoria del navegador tras guardarlo en el servidor
      setTokenInput("");
      setReplacingToken(false);
      setTerminals((prev) =>
        prev.map((t) =>
          t.id === targetTerminalId ? { ...t, operatingMode: mode } : t
        )
      );

      await syncStoreFieldsLocally({
        mpHasAccessToken: Boolean(data.mpHasAccessToken),
        mpTerminalId: data.mpTerminalId ?? targetTerminalId,
        mpOperatingMode: data.mpOperatingMode ?? mode,
      });

      setFeedback({
        type: "success",
        text:
          mode === "PDV"
            ? `Terminal ${targetTerminalId} activada en Modo PDV. Ya puedes enviar cobros automáticos desde /caja.`
            : `Terminal ${targetTerminalId} cambiada a Modo Independiente (STANDALONE). Ahora puedes cobrar directo en la máquina sin usar el PC.`,
      });
    } catch {
      setFeedback({
        type: "error",
        text: "Error de red al configurar la máquina Point.",
      });
    } finally {
      setActivatingMode(null);
    }
  }

  async function handleDisconnect() {
    setFeedback(null);
    if (!isOnline) {
      setFeedback({
        type: "error",
        text: "Necesitas conexión a internet para desvincular la terminal.",
      });
      return;
    }

    setDisconnecting(true);
    try {
      const res = await fetch("/api/mercadopago/terminals", {
        method: "DELETE",
      });
      const data = (await res.json().catch(() => null)) as
        | { ok?: boolean; error?: string }
        | null;

      if (!res.ok || !data?.ok) {
        setFeedback({
          type: "error",
          text: data?.error ?? "No se pudo desvincular la terminal.",
        });
        return;
      }

      setTokenInput("");
      setReplacingToken(false);
      setTerminals([]);
      setSearchPerformed(false);
      setSelectedTerminalId("");

      await syncStoreFieldsLocally({
        mpHasAccessToken: false,
        mpTerminalId: null,
        mpOperatingMode: null,
      });

      setFeedback({
        type: "success",
        text: "Credenciales de Mercado Pago Point eliminadas de esta tienda.",
      });
    } catch {
      setFeedback({
        type: "error",
        text: "Error de red al desvincular la terminal.",
      });
    } finally {
      setDisconnecting(false);
    }
  }

  return (
    <section className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
      {/* Cabecera de la tarjeta */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3">
        <div className="flex items-center gap-2.5">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-sky-100 text-sky-700">
            <CreditCard className="h-5 w-5" />
          </div>
          <div>
            <h2 className="text-base font-black text-slate-900">
              💳 Terminal Mercado Pago Point
            </h2>
            <p className="text-xs text-slate-500">
              Envía el monto automáticamente desde Caja a tu Point Smart en Modo
              PDV (configuración aislada por tienda).
            </p>
          </div>
        </div>

        {/* Insignia de estado actual */}
        {hasSavedToken && savedTerminalId ? (
          savedMode === "STANDALONE" ? (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-100 px-3 py-1 text-xs font-extrabold text-amber-900">
              <span className="h-2 w-2 rounded-full bg-amber-500" />
              Modo Independiente (STANDALONE)
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-100 px-3 py-1 text-xs font-extrabold text-emerald-900">
              <span className="h-2 w-2 rounded-full bg-emerald-600" />
              Activo en Modo PDV
            </span>
          )
        ) : (
          <span className="inline-flex items-center gap-1.5 rounded-full bg-slate-100 px-3 py-1 text-xs font-bold text-slate-600">
            No configurado
          </span>
        )}
      </div>

      {/* Mensajes de estado */}
      {feedback && (
        <div
          role="status"
          className={`flex items-start gap-2.5 rounded-xl border px-4 py-3 text-sm font-semibold ${
            feedback.type === "success"
              ? "border-emerald-300 bg-emerald-50 text-emerald-900"
              : "border-red-300 bg-red-50 text-red-800"
          }`}
        >
          {feedback.type === "success" ? (
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
          ) : (
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
          )}
          <div className="min-w-0 flex-1 space-y-1">
            <div>{feedback.text}</div>
            {feedback.detail && (
              <div className="rounded-lg bg-white/80 px-2.5 py-1.5 font-mono text-[11px] font-medium break-words text-red-950">
                {feedback.detail}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Resumen de terminal ya vinculado + controles rápidos PDV / STANDALONE */}
      {hasSavedToken && savedTerminalId && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border-2 border-sky-200 bg-sky-50/70 p-4">
          <div className="space-y-0.5">
            <div className="text-xs font-bold uppercase tracking-wide text-sky-900/70">
              Terminal vinculada a este almacén
            </div>
            <div className="font-mono text-sm font-black text-slate-950">
              {savedTerminalId}
            </div>
            <div className="text-xs font-medium text-slate-600">
              {savedMode === "STANDALONE"
                ? "La máquina funciona por su cuenta (no recibe cobros automáticos desde Caja)."
                : "Lista para recibir cobros con Tarjeta y Pago Mixto directamente desde /caja."}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {savedMode === "STANDALONE" ? (
              <button
                type="button"
                disabled={!isOnline || activatingMode !== null}
                onClick={() =>
                  void handleSetTerminalMode(savedTerminalId, "PDV")
                }
                className="inline-flex h-10 cursor-pointer items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 text-xs font-black text-white shadow-xs hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {activatingMode === "PDV" ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Power className="h-4 w-4" />
                )}
                Reactivar Modo PDV
              </button>
            ) : (
              <button
                type="button"
                disabled={!isOnline || activatingMode !== null}
                onClick={() =>
                  void handleSetTerminalMode(savedTerminalId, "STANDALONE")
                }
                className="inline-flex h-10 cursor-pointer items-center gap-1.5 rounded-xl border-2 border-amber-400 bg-white px-3.5 text-xs font-extrabold text-amber-950 hover:bg-amber-50 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {activatingMode === "STANDALONE" ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Smartphone className="h-4 w-4" />
                )}
                Volver a Modo Standalone
              </button>
            )}

            <button
              type="button"
              disabled={!isOnline || disconnecting}
              onClick={() => void handleDisconnect()}
              className="inline-flex h-10 cursor-pointer items-center gap-1.5 rounded-xl border border-red-200 bg-white px-3 text-xs font-bold text-red-700 hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-50"
              title="Desvincular terminal y borrar Access Token"
            >
              {disconnecting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Trash2 className="h-3.5 w-3.5" />
              )}
              Desvincular
            </button>
          </div>
        </div>
      )}

      {/* Campo Access Token (nunca muestra el token ya guardado en texto plano) */}
      <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label
            htmlFor="mp-access-token"
            className="flex items-center gap-1.5 text-xs font-extrabold uppercase tracking-wide text-slate-700"
          >
            <KeyRound className="h-4 w-4 text-sky-600" />
            Access Token de Producción (Mercado Pago)
          </label>

          {hasSavedToken && !replacingToken && (
            <button
              type="button"
              onClick={() => {
                setReplacingToken(true);
                setFeedback(null);
              }}
              className="cursor-pointer rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-bold text-slate-700 hover:bg-slate-100"
            >
              Reemplazar Access Token
            </button>
          )}

          {hasSavedToken && replacingToken && (
            <button
              type="button"
              onClick={() => {
                setReplacingToken(false);
                setTokenInput("");
              }}
              className="cursor-pointer rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-bold text-slate-600 hover:bg-slate-100"
            >
              Mantener token actual
            </button>
          )}
        </div>

        {showTokenInput ? (
          <div className="space-y-2">
            <input
              id="mp-access-token"
              name="mp-prod-token-field"
              type="password"
              autoComplete="new-password"
              spellCheck={false}
              value={tokenInput}
              onChange={(e) => setTokenInput(e.target.value)}
              placeholder="APP_USR-0000000000000000-..."
              className="w-full rounded-xl border border-slate-300 bg-white px-4 py-2.5 font-mono text-sm text-slate-900 focus:border-sky-600 focus:outline-none"
            />
            <p className="text-xs text-slate-500">
              Lo encuentras en Mercado Pago Developers → Tus integraciones →
              Credenciales de producción. Se guarda encriptado y nunca vuelve a
              mostrarse en pantalla.
            </p>
          </div>
        ) : (
          <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs font-bold text-emerald-900">
            <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-600" />
            <span>
              Access Token configurado y protegido en el servidor (oculto por
              seguridad).
            </span>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2.5 pt-1">
          <button
            type="button"
            disabled={!isOnline || searching}
            onClick={() => void handleSearchTerminals()}
            className="inline-flex h-11 cursor-pointer items-center gap-2 rounded-xl bg-slate-900 px-4 text-sm font-extrabold text-white shadow-xs hover:bg-slate-800 disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-500"
          >
            {searching ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : searchPerformed ? (
              <RefreshCw className="h-4 w-4" />
            ) : (
              <Search className="h-4 w-4" />
            )}
            {searching
              ? "Buscando máquinas Point..."
              : "🔍 Buscar mis máquinas Point"}
          </button>
        </div>
      </div>

      {/* Lista de terminales encontradas */}
      {terminals.length > 0 && (
        <div className="space-y-3 rounded-xl border border-sky-200 bg-white p-4">
          <div className="text-xs font-extrabold uppercase tracking-wide text-slate-700">
            Elige tu máquina Point Smart ({terminals.length})
          </div>

          <div className="space-y-2">
            {terminals.map((term) => {
              const isSelected = selectedTerminalId === term.id;
              return (
                <label
                  key={term.id}
                  className={`flex cursor-pointer flex-wrap items-center justify-between gap-3 rounded-xl border-2 p-3 transition-colors ${
                    isSelected
                      ? "border-sky-600 bg-sky-50/70"
                      : "border-slate-200 bg-white hover:border-slate-300"
                  }`}
                >
                  <div className="flex items-center gap-3">
                    <input
                      type="radio"
                      name="mp-terminal-select"
                      checked={isSelected}
                      onChange={() => setSelectedTerminalId(term.id)}
                      className="h-4 w-4 accent-sky-600"
                    />
                    <div>
                      <div className="font-mono text-sm font-black text-slate-950">
                        {term.id}
                      </div>
                      <div className="text-xs text-slate-500">
                        {term.externalPosId
                          ? `Caja: ${term.externalPosId}`
                          : term.posId
                            ? `POS #${term.posId}`
                            : "Terminal Point Smart"}
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {term.status && (
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-[11px] font-extrabold ${
                          term.status.toUpperCase() === "ON"
                            ? "bg-emerald-100 text-emerald-900"
                            : "bg-amber-100 text-amber-900"
                        }`}
                      >
                        {term.status.toUpperCase() === "ON"
                          ? "En línea"
                          : `Estado: ${term.status}`}
                      </span>
                    )}
                    <span
                      className={`rounded-full px-2.5 py-0.5 text-[11px] font-extrabold ${
                        term.operatingMode === "PDV"
                          ? "bg-emerald-100 text-emerald-900"
                          : "bg-slate-100 text-slate-700"
                      }`}
                    >
                      Modo actual: {term.operatingMode}
                    </span>
                  </div>
                </label>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
            <button
              type="button"
              disabled={
                !isOnline || !selectedTerminalId || activatingMode !== null
              }
              onClick={() =>
                void handleSetTerminalMode(selectedTerminalId, "PDV")
              }
              className="inline-flex h-11 cursor-pointer items-center gap-2 rounded-xl bg-sky-600 px-5 text-sm font-black text-white shadow-sm hover:bg-sky-700 disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-500"
            >
              {activatingMode === "PDV" ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <CheckCircle2 className="h-4 w-4" />
              )}
              {activatingMode === "PDV"
                ? "Activando Modo PDV..."
                : "Activar en Modo PDV y Guardar"}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
