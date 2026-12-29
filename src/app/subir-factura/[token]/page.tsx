"use client";

import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  FileUp,
  Loader2,
  Store,
} from "lucide-react";
import { use, useEffect, useRef, useState, type ChangeEvent } from "react";
import { prepareInvoiceFile } from "@/lib/image-compress";

type MobileUploadStatus =
  | "checking"
  | "ready"
  | "uploading"
  | "sent"
  | "expired"
  | "error";

interface PageProps {
  params: Promise<{ token: string }>;
}

export default function SubirFacturaMovilPage({ params }: PageProps) {
  const { token } = use(params);
  const [status, setStatus] = useState<MobileUploadStatus>("checking");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [sizeInfo, setSizeInfo] = useState<string | null>(null);

  const cameraInputRef = useRef<HTMLInputElement>(null);
  const galleryInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let active = true;
    async function verifyToken() {
      try {
        const res = await fetch(`/api/invoices/qr-session/${token}`, {
          cache: "no-store",
        });
        if (!active) return;

        if (!res.ok) {
          setStatus("expired");
          setErrorMessage(
            "Este código QR ya venció o no existe. Genera uno nuevo en el computador."
          );
          return;
        }

        const data = (await res.json()) as { status: string };
        if (data.status === "waiting") {
          setStatus("ready");
        } else if (data.status === "uploaded" || data.status === "consumed") {
          setStatus("sent");
        } else {
          setStatus("expired");
          setErrorMessage(
            "Este código QR expiró. Genera uno nuevo en la pantalla de Inventario del computador."
          );
        }
      } catch {
        if (!active) return;
        setStatus("error");
        setErrorMessage(
          "No se pudo conectar con el computador. Verifica que estés en el mismo Wi-Fi o con internet."
        );
      }
    }

    void verifyToken();
    return () => {
      active = false;
    };
  }, [token]);

  async function handleFilePicked(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;

    setStatus("uploading");
    setErrorMessage(null);

    try {
      const prepared = await prepareInvoiceFile(file);
      setPreviewUrl(prepared.previewDataUrl);
      setSizeInfo(
        prepared.compressedSizeKB < prepared.originalSizeKB
          ? `Optimizada (${prepared.originalSizeKB} KB → ${prepared.compressedSizeKB} KB)`
          : `${prepared.compressedSizeKB} KB`
      );

      const res = await fetch(`/api/invoices/qr-session/${token}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fileName: prepared.fileName,
          mimeType: prepared.mimeType,
          base64Data: prepared.base64Data,
        }),
      });

      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as {
          error?: string;
        } | null;
        throw new Error(
          body?.error ?? "No se pudo enviar la foto al computador."
        );
      }

      setStatus("sent");
    } catch (err) {
      setStatus("ready");
      setErrorMessage(
        err instanceof Error
          ? err.message
          : "Ocurrió un error al enviar la foto. Intenta nuevamente."
      );
    }
  }

  return (
    <div className="flex min-h-screen flex-col items-center justify-between bg-slate-950 px-5 py-8 text-white">
      {/* Encabezado simple */}
      <div className="flex flex-col items-center text-center">
        <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-emerald-500 text-slate-950 shadow-lg">
          <Store className="h-7 w-7 stroke-[2.4]" />
        </div>
        <h1 className="mt-3 text-xl font-black tracking-tight">
          Enviar Factura al PC
        </h1>
        <p className="mt-1 max-w-xs text-sm text-slate-400">
          Sin iniciar sesión ni WhatsApp. La foto aparecerá sola en tu computador.
        </p>
      </div>

      {/* Área principal */}
      <div className="my-6 flex w-full max-w-md flex-col items-center">
        {status === "checking" && (
          <div className="flex flex-col items-center gap-3 py-12">
            <Loader2 className="h-12 w-12 animate-spin text-emerald-400" />
            <p className="text-base font-semibold text-slate-300">
              Conectando con el computador...
            </p>
          </div>
        )}

        {status === "ready" && (
          <div className="w-full space-y-4">
            {errorMessage && (
              <div className="rounded-2xl border border-red-400/50 bg-red-500/20 p-4 text-center text-sm font-semibold text-red-100">
                {errorMessage}
              </div>
            )}

            {/* Inputs ocultos */}
            <input
              ref={cameraInputRef}
              type="file"
              accept="image/*"
              capture="environment"
              onChange={(e) => void handleFilePicked(e)}
              className="hidden"
            />
            <input
              ref={galleryInputRef}
              type="file"
              accept="image/*,application/pdf"
              onChange={(e) => void handleFilePicked(e)}
              className="hidden"
            />

            {/* Botón GIGANTE principal */}
            <button
              type="button"
              onClick={() => cameraInputRef.current?.click()}
              className="flex min-h-[220px] w-full cursor-pointer flex-col items-center justify-center gap-4 rounded-3xl bg-emerald-500 px-6 py-8 text-slate-950 shadow-2xl shadow-emerald-950/60 transition-transform active:scale-[0.98]"
            >
              <div className="flex h-20 w-20 items-center justify-center rounded-full bg-slate-950/15">
                <Camera className="h-11 w-11 stroke-[2.2]" />
              </div>
              <span className="text-2xl font-black leading-tight text-center">
                Tomar Foto a la Factura
              </span>
              <span className="text-sm font-bold text-slate-900/80">
                Toca aquí para abrir la cámara trasera
              </span>
            </button>

            {/* Alternativa secundaria */}
            <button
              type="button"
              onClick={() => galleryInputRef.current?.click()}
              className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-2xl border border-slate-700 bg-slate-900 px-5 py-4 text-sm font-bold text-slate-200 active:bg-slate-800"
            >
              <FileUp className="h-5 w-5 text-slate-400" />
              O elegir foto / PDF guardado en mi celular
            </button>

            <div className="rounded-2xl border border-slate-800 bg-slate-900/80 p-4 text-xs text-slate-400">
              <p className="font-bold text-slate-200">Consejo para mejor lectura:</p>
              <p className="mt-1">
                Apoya la factura en una mesa bien iluminada y procura que se
                vean claros los nombres, cantidades y precios netos.
              </p>
            </div>
          </div>
        )}

        {status === "uploading" && (
          <div className="flex w-full flex-col items-center gap-4 rounded-3xl border border-slate-800 bg-slate-900 p-8 text-center">
            {previewUrl && (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={previewUrl}
                alt="Vista previa de factura"
                className="max-h-48 rounded-xl border border-slate-700 object-contain"
              />
            )}
            <Loader2 className="h-10 w-10 animate-spin text-emerald-400" />
            <div>
              <p className="text-lg font-extrabold text-white">
                Enviando factura al computador...
              </p>
              {sizeInfo && (
                <p className="mt-1 text-xs text-slate-400">{sizeInfo}</p>
              )}
            </div>
          </div>
        )}

        {status === "sent" && (
          <div className="flex w-full flex-col items-center gap-4 rounded-3xl border-2 border-emerald-500/60 bg-emerald-500/15 p-8 text-center">
            <div className="flex h-20 w-20 items-center justify-center rounded-full bg-emerald-500 text-slate-950">
              <CheckCircle2 className="h-12 w-12 stroke-[2.5]" />
            </div>
            <h2 className="text-2xl font-black text-white">
              ¡Foto enviada con éxito!
            </h2>
            <p className="text-sm font-medium text-emerald-100">
              Tu factura ya apareció en la pantalla del computador. Ya puedes
              cerrar esta ventana en tu celular.
            </p>
            {previewUrl && (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={previewUrl}
                alt="Factura enviada"
                className="mt-2 max-h-44 rounded-xl border border-emerald-500/40 object-contain"
              />
            )}
          </div>
        )}

        {(status === "expired" || status === "error") && (
          <div className="flex w-full flex-col items-center gap-4 rounded-3xl border border-amber-500/50 bg-amber-500/15 p-8 text-center">
            <AlertTriangle className="h-14 w-14 text-amber-400" />
            <h2 className="text-xl font-black text-white">
              {status === "expired" ? "Código QR expirado" : "Error de conexión"}
            </h2>
            <p className="text-sm text-amber-100">{errorMessage}</p>
          </div>
        )}
      </div>

      {/* Pie */}
      <p className="text-center text-xs text-slate-500">
        POS Almacén Chile • Captura segura de un solo uso
      </p>
    </div>
  );
}
