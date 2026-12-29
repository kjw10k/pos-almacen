"use client";

import { AlertTriangle, Barcode, Camera, Loader2, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

interface BarcodeCameraScannerProps {
  open: boolean;
  title?: string;
  subtitle?: string;
  onDetected: (barcode: string) => void;
  onClose: () => void;
}

function playScanBeep() {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.value = 1400;
    gain.gain.value = 0.08;
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.09);
    setTimeout(() => {
      void ctx.close();
    }, 200);
  } catch {
    // Audio no disponible o bloqueado
  }
}

export function BarcodeCameraScanner({
  open,
  title = "Escanear Código de Barras",
  subtitle = "Apunta la cámara trasera al código EAN-13 del envase",
  onDetected,
  onClose,
}: BarcodeCameraScannerProps) {
  const reactId = useId();
  const containerId = `barcode-reader-${reactId.replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const [initializing, setInitializing] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const detectedRef = useRef(false);
  const onDetectedRef = useRef(onDetected);

  useEffect(() => {
    onDetectedRef.current = onDetected;
  }, [onDetected]);

  useEffect(() => {
    if (!open) return;

    detectedRef.current = false;
    setInitializing(true);
    setError(null);

    let aborted = false;
    let html5Qr: {
      isScanning?: boolean;
      stop: () => Promise<void>;
      clear: () => void;
    } | null = null;

    async function startScanner() {
      if (
        typeof navigator === "undefined" ||
        !navigator.mediaDevices?.getUserMedia
      ) {
        setInitializing(false);
        setError(
          "Este navegador no permite acceso a la cámara (en celulares requiere HTTPS o localhost)."
        );
        return;
      }

      try {
        const { Html5Qrcode, Html5QrcodeSupportedFormats } = await import(
          "html5-qrcode"
        );
        if (aborted) return;

        const scanner = new Html5Qrcode(containerId, {
          verbose: false,
          formatsToSupport: [
            Html5QrcodeSupportedFormats.EAN_13,
            Html5QrcodeSupportedFormats.EAN_8,
            Html5QrcodeSupportedFormats.UPC_A,
            Html5QrcodeSupportedFormats.UPC_E,
            Html5QrcodeSupportedFormats.CODE_128,
            Html5QrcodeSupportedFormats.CODE_39,
            Html5QrcodeSupportedFormats.ITF,
          ],
          experimentalFeatures: {
            useBarCodeDetectorIfSupported: true,
          },
        });
        html5Qr = scanner;

        await scanner.start(
          { facingMode: "environment" },
          {
            fps: 12,
            qrbox: { width: 260, height: 140 },
            aspectRatio: 1.5,
          },
          (decodedText) => {
            if (detectedRef.current || aborted) return;
            const cleaned = decodedText.trim();
            if (!cleaned) return;

            detectedRef.current = true;
            playScanBeep();
            if (typeof navigator !== "undefined" && navigator.vibrate) {
              navigator.vibrate(80);
            }

            void scanner
              .stop()
              .catch(() => undefined)
              .finally(() => {
                try {
                  scanner.clear();
                } catch {
                  // ignore
                }
                onDetectedRef.current(cleaned);
              });
          },
          () => {
            // Frame sin código aún; continuar escaneando silenciosamente
          }
        );

        if (aborted) {
          await scanner.stop().catch(() => undefined);
          try {
            scanner.clear();
          } catch {
            // ignore
          }
          return;
        }

        setInitializing(false);
      } catch (err) {
        if (aborted) return;
        setInitializing(false);
        const msg = err instanceof Error ? err.message : String(err);
        if (
          msg.toLowerCase().includes("permission") ||
          msg.toLowerCase().includes("notallowed")
        ) {
          setError(
            "Permiso de cámara denegado. Autoriza el uso de la cámara en tu navegador e intenta nuevamente."
          );
        } else if (
          msg.toLowerCase().includes("notfound") ||
          msg.toLowerCase().includes("device")
        ) {
          setError(
            "No se detectó una cámara disponible en este dispositivo."
          );
        } else {
          setError(
            "No fue posible abrir la cámara trasera. Verifica que no esté en uso por otra aplicación."
          );
        }
      }
    }

    void startScanner();

    return () => {
      aborted = true;
      if (html5Qr) {
        const instance = html5Qr;
        html5Qr = null;
        void instance
          .stop()
          .catch(() => undefined)
          .finally(() => {
            try {
              instance.clear();
            } catch {
              // ignore
            }
          });
      }
    };
  }, [open, containerId]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/85 p-4 backdrop-blur-xs">
      <div className="w-full max-w-md overflow-hidden rounded-2xl bg-slate-900 text-white shadow-2xl">
        {/* Cabecera */}
        <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3.5">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-500 text-slate-950">
              <Camera className="h-5 w-5" />
            </div>
            <div>
              <h3 className="text-sm font-black text-white">{title}</h3>
              <p className="text-xs text-slate-400">{subtitle}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="cursor-pointer rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
            aria-label="Cerrar escáner de cámara"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Visor de cámara */}
        <div className="relative bg-black p-3">
          {initializing && !error && (
            <div className="flex h-64 flex-col items-center justify-center gap-3 text-slate-300">
              <Loader2 className="h-9 w-9 animate-spin text-emerald-400" />
              <span className="text-xs font-semibold">
                Iniciando cámara trasera...
              </span>
            </div>
          )}

          {error && (
            <div className="flex h-64 flex-col items-center justify-center gap-3 p-6 text-center">
              <AlertTriangle className="h-10 w-10 text-amber-400" />
              <p className="text-sm font-semibold text-amber-100">{error}</p>
            </div>
          )}

          <div
            id={containerId}
            className={`w-full overflow-hidden rounded-xl ${
              initializing || error ? "hidden" : "block"
            }`}
          />
        </div>

        {/* Pie de ayuda */}
        <div className="flex items-center justify-between gap-3 border-t border-slate-800 px-4 py-3 text-xs text-slate-400">
          <span className="inline-flex items-center gap-1.5">
            <Barcode className="h-4 w-4 text-emerald-400" />
            Soporta EAN-13, EAN-8, UPC y Code 128
          </span>
          <button
            type="button"
            onClick={onClose}
            className="cursor-pointer rounded-lg bg-slate-800 px-3 py-1.5 text-xs font-bold text-white hover:bg-slate-700"
          >
            Cancelar
          </button>
        </div>
      </div>
    </div>
  );
}
