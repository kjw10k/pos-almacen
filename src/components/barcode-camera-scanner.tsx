"use client";

import { AlertTriangle, Barcode, Camera, Keyboard, Loader2, X } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";

interface BarcodeCameraScannerProps {
  open: boolean;
  title?: string;
  subtitle?: string;
  onDetected: (barcode: string) => void;
  onClose: () => void;
}

interface Html5QrcodeHandle {
  isScanning?: boolean;
  stop: () => Promise<void>;
  clear: () => void;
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
      void ctx.close().catch(() => undefined);
    }, 200);
  } catch {
    // Audio no disponible o bloqueado
  }
}

/**
 * Libera forzosamente cualquier MediaStreamTrack activo dentro del contenedor
 * para garantizar que el LED de la cámara se apague siempre al cerrar o fallar.
 */
function releaseVideoTracksInContainer(containerId: string): void {
  if (typeof document === "undefined") return;
  try {
    const container = document.getElementById(containerId);
    if (!container) return;
    const videos = container.querySelectorAll("video");
    videos.forEach((video) => {
      try {
        const stream = video.srcObject as MediaStream | null;
        if (stream && typeof stream.getTracks === "function") {
          stream.getTracks().forEach((track) => {
            try {
              track.stop();
            } catch {
              // ignorar error al detener track individual
            }
          });
        }
        video.pause();
        video.srcObject = null;
      } catch {
        // ignorar
      }
    });
  } catch {
    // ignorar
  }
}

function classifyCameraError(err: unknown): {
  title: string;
  detail: string;
} {
  const errName =
    err && typeof err === "object" && "name" in err
      ? String((err as { name?: unknown }).name ?? "")
      : "";
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  const nameLower = errName.toLowerCase();

  if (
    nameLower === "notallowederror" ||
    nameLower === "permissiondeniederror" ||
    nameLower === "securityerror" ||
    msg.includes("permission") ||
    msg.includes("notallowed") ||
    msg.includes("denied")
  ) {
    return {
      title: "Permiso de cámara rechazado",
      detail:
        "Autoriza el acceso a la cámara en el candado de la barra del navegador o escribe el código de barras manualmente (o con pistola USB).",
    };
  }

  if (
    nameLower === "notfounderror" ||
    nameLower === "devicesnotfounderror" ||
    msg.includes("notfound") ||
    msg.includes("requested device not found") ||
    msg.includes("no camera")
  ) {
    return {
      title: "No se encontró cámara en este equipo",
      detail:
        "Este computador o dispositivo no tiene cámara disponible. Puedes usar una pistola láser USB o escribir el código de barras manualmente.",
    };
  }

  if (
    nameLower === "notreadableerror" ||
    nameLower === "trackstarterror" ||
    msg.includes("in use") ||
    msg.includes("notreadable")
  ) {
    return {
      title: "La cámara está ocupada por otra aplicación",
      detail:
        "Cierra otras pestañas o programas que estén usando la cámara, o escribe el código manualmente.",
    };
  }

  return {
    title: "No fue posible abrir la cámara",
    detail:
      "Verifica que tu navegador permita acceso a la cámara (en celulares requiere HTTPS) o ingresa el código de barras manualmente.",
  };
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
  const [cameraError, setCameraError] = useState<{
    title: string;
    detail: string;
  } | null>(null);
  const detectedRef = useRef(false);
  const onDetectedRef = useRef(onDetected);
  const scannerRef = useRef<Html5QrcodeHandle | null>(null);

  useEffect(() => {
    onDetectedRef.current = onDetected;
  }, [onDetected]);

  const stopAndCleanupScanner = useCallback(async () => {
    const instance = scannerRef.current;
    scannerRef.current = null;
    if (instance) {
      try {
        if (instance.isScanning !== false) {
          await instance.stop();
        }
      } catch {
        // Ignorar si ya estaba detenido o nunca inició stream
      }
      try {
        instance.clear();
      } catch {
        // Ignorar errores de limpieza del DOM
      }
    }
    releaseVideoTracksInContainer(containerId);
  }, [containerId]);

  const handleSafeClose = useCallback(() => {
    void stopAndCleanupScanner().finally(() => {
      onClose();
    });
  }, [stopAndCleanupScanner, onClose]);

  useEffect(() => {
    if (!open) return;

    detectedRef.current = false;
    setInitializing(true);
    setCameraError(null);

    let aborted = false;

    async function startScanner() {
      if (
        typeof navigator === "undefined" ||
        !navigator.mediaDevices ||
        typeof navigator.mediaDevices.getUserMedia !== "function"
      ) {
        setInitializing(false);
        setCameraError({
          title: "Cámara no disponible en este navegador",
          detail:
            "Este navegador no expone acceso a cámara (en celulares requiere HTTPS o localhost). Puedes escribir el código manualmente o usar pistola USB.",
        });
        return;
      }

      // 1. Pre-validación explícita de permiso y disponibilidad con liberación inmediata del stream
      let probeStream: MediaStream | null = null;
      let preferredFacing: "environment" | "user" = "environment";
      try {
        try {
          probeStream = await navigator.mediaDevices.getUserMedia({
            video: { facingMode: { ideal: "environment" } },
            audio: false,
          });
        } catch (probeErr) {
          const probeName =
            probeErr && typeof probeErr === "object" && "name" in probeErr
              ? String((probeErr as { name?: unknown }).name ?? "")
              : "";
          if (probeName === "OverconstrainedError") {
            preferredFacing = "user";
            probeStream = await navigator.mediaDevices.getUserMedia({
              video: true,
              audio: false,
            });
          } else {
            throw probeErr;
          }
        }
      } catch (err) {
        if (aborted) return;
        setInitializing(false);
        setCameraError(classifyCameraError(err));
        return;
      } finally {
        if (probeStream) {
          try {
            probeStream.getTracks().forEach((t) => {
              try {
                t.stop();
              } catch {
                // ignorar
              }
            });
          } catch {
            // ignorar
          }
        }
      }

      if (aborted) return;

      // 2. Iniciar lectura con html5-qrcode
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
        scannerRef.current = scanner;

        const scanConfig = {
          fps: 12,
          qrbox: { width: 260, height: 140 },
          aspectRatio: 1.5,
        };

        const onScanSuccess = (decodedText: string) => {
          if (detectedRef.current || aborted) return;
          const cleaned = decodedText.trim();
          if (!cleaned) return;

          detectedRef.current = true;
          playScanBeep();
          if (typeof navigator !== "undefined" && navigator.vibrate) {
            try {
              navigator.vibrate(80);
            } catch {
              // ignorar
            }
          }

          void stopAndCleanupScanner().finally(() => {
            onDetectedRef.current(cleaned);
          });
        };

        try {
          await scanner.start(
            { facingMode: preferredFacing },
            scanConfig,
            onScanSuccess,
            () => {
              // Frame sin código aún; continuar escaneando silenciosamente
            }
          );
        } catch (startErr) {
          // Si falla la cámara trasera en un PC/notebook, reintentar con cámara frontal/predeterminada
          if (preferredFacing === "environment" && !aborted) {
            await scanner.start(
              { facingMode: "user" },
              scanConfig,
              onScanSuccess,
              () => undefined
            );
          } else {
            throw startErr;
          }
        }

        if (aborted) {
          await stopAndCleanupScanner();
          return;
        }

        setInitializing(false);
      } catch (err) {
        await stopAndCleanupScanner();
        if (aborted) return;
        setInitializing(false);
        setCameraError(classifyCameraError(err));
      }
    }

    void startScanner();

    return () => {
      aborted = true;
      void stopAndCleanupScanner();
    };
  }, [open, containerId, stopAndCleanupScanner]);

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
            onClick={handleSafeClose}
            className="cursor-pointer rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
            aria-label="Cerrar escáner de cámara"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Visor de cámara */}
        <div className="relative bg-black p-3">
          {initializing && !cameraError && (
            <div className="flex h-64 flex-col items-center justify-center gap-3 text-slate-300">
              <Loader2 className="h-9 w-9 animate-spin text-emerald-400" />
              <span className="text-xs font-semibold">
                Iniciando cámara...
              </span>
            </div>
          )}

          {cameraError && (
            <div className="flex min-h-64 flex-col items-center justify-center gap-3 rounded-xl bg-slate-950/80 p-6 text-center">
              <AlertTriangle className="h-10 w-10 text-amber-400" />
              <h4 className="text-sm font-black text-amber-200">
                {cameraError.title}
              </h4>
              <p className="text-xs leading-relaxed text-slate-300">
                {cameraError.detail}
              </p>
              <button
                type="button"
                onClick={handleSafeClose}
                className="mt-1 inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-emerald-500 px-4 py-2 text-xs font-black text-slate-950 hover:bg-emerald-400"
              >
                <Keyboard className="h-4 w-4" />
                Ingresar código manualmente
              </button>
            </div>
          )}

          <div
            id={containerId}
            className={`w-full overflow-hidden rounded-xl ${
              initializing || cameraError ? "hidden" : "block"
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
            onClick={handleSafeClose}
            className="cursor-pointer rounded-lg bg-slate-800 px-3 py-1.5 text-xs font-bold text-white hover:bg-slate-700"
          >
            Cerrar
          </button>
        </div>
      </div>
    </div>
  );
}
