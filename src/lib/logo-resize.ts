export const BRAND_COLOR_PRESETS = [
  { name: "Esmeralda", hex: "#10b981" },
  { name: "Azul", hex: "#2563eb" },
  { name: "Naranja", hex: "#ea580c" },
  { name: "Rojo", hex: "#dc2626" },
  { name: "Morado", hex: "#7c3aed" },
  { name: "Teal", hex: "#0d9488" },
] as const;

export function normalizeHexColor(value: string | null | undefined): string {
  if (!value) return "#10b981";
  const trimmed = value.trim();
  return /^#[0-9a-fA-F]{6}$/.test(trimmed) ? trimmed.toLowerCase() : "#10b981";
}

/**
 * Devuelve "#0f172a" (oscuro) o "#ffffff" (blanco) para garantizar alto contraste
 * sobre cualquier color principal elegido por el dueño.
 */
export function getContrastTextForHex(hex: string): "#0f172a" | "#ffffff" {
  const clean = normalizeHexColor(hex).slice(1);
  const r = Number.parseInt(clean.slice(0, 2), 16);
  const g = Number.parseInt(clean.slice(2, 4), 16);
  const b = Number.parseInt(clean.slice(4, 6), 16);
  // Luminancia relativa percibida (YIQ)
  const yiq = (r * 299 + g * 587 + b * 114) / 1000;
  return yiq >= 155 ? "#0f172a" : "#ffffff";
}

const MAX_LOGO_DIM = 220;

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("No se pudo leer la imagen del logo."));
    img.src = src;
  });
}

/**
 * Redimensiona un logo (PNG/JPG/WEBP) en el cliente a máx. 220x220 px
 * para almacenarlo liviano en Neon Postgres y Dexie.js (100% offline-ready).
 */
export async function resizeStoreLogoFile(file: File): Promise<string> {
  const mime = (file.type || "").toLowerCase();
  if (!mime.startsWith("image/")) {
    throw new Error("Selecciona un archivo de imagen válido (PNG, JPG o WEBP).");
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await loadImage(objectUrl);
    const natW = img.naturalWidth || img.width;
    const natH = img.naturalHeight || img.height;
    const scale = Math.min(1, MAX_LOGO_DIM / Math.max(natW, natH));
    const targetW = Math.max(1, Math.round(natW * scale));
    const targetH = Math.max(1, Math.round(natH * scale));

    const canvas = document.createElement("canvas");
    canvas.width = targetW;
    canvas.height = targetH;

    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error("No se pudo inicializar el procesador de imagen.");
    }

    const keepPng = mime === "image/png" || mime === "image/webp";
    if (!keepPng) {
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, targetW, targetH);
    }
    ctx.drawImage(img, 0, 0, targetW, targetH);

    // Preferir PNG para conservar transparencias; si pesa > 95KB, comprimir a JPEG
    let dataUrl = keepPng
      ? canvas.toDataURL("image/png")
      : canvas.toDataURL("image/jpeg", 0.85);

    if (dataUrl.length > 130_000) {
      const whiteCanvas = document.createElement("canvas");
      whiteCanvas.width = targetW;
      whiteCanvas.height = targetH;
      const wCtx = whiteCanvas.getContext("2d");
      if (wCtx) {
        wCtx.fillStyle = "#ffffff";
        wCtx.fillRect(0, 0, targetW, targetH);
        wCtx.drawImage(img, 0, 0, targetW, targetH);
        dataUrl = whiteCanvas.toDataURL("image/jpeg", 0.82);
      }
    }

    return dataUrl;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}
