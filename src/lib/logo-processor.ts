import {
  detectImageMimeFromMagicBytes,
  validateSafeLogoDataUrl,
} from "./sanitize";

export interface ProcessedLogoResult {
  dataUrl: string;
  mimeType: "image/webp" | "image/png" | "image/jpeg";
  bytes: number;
  sizeKB: number;
  width: number;
  height: number;
  trimmedMargins: boolean;
}

const MAX_LOGO_SIDE_PX = 256;
const WORKING_MAX_SIDE_PX = 1024;
const TARGET_MAX_BYTES = 80 * 1024; // 80 KB garantizados

function loadHtmlImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () =>
      reject(
        new Error(
          "No se pudo leer la imagen porque el archivo está dañado o no es una imagen válida. Prueba con otro PNG, JPG o WEBP."
        )
      );
    img.src = src;
  });
}

export function getDataUrlBinaryBytes(dataUrl: string): number {
  const commaIdx = dataUrl.indexOf(",");
  if (commaIdx < 0) return 0;
  const base64 = dataUrl.slice(commaIdx + 1);
  if (!base64) return 0;
  const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((base64.length * 3) / 4) - padding);
}

/**
 * Detecta la caja de contenido útil para recortar márgenes vacíos excesivos
 * (transparencia o fondo blanco uniforme en las 4 esquinas).
 */
function detectTrimBounds(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number
): { sx: number; sy: number; sw: number; sh: number; trimmed: boolean } {
  const { data } = ctx.getImageData(0, 0, width, height);

  const isPixelTransparent = (idx: number) => data[idx + 3] < 12;
  const isPixelNearWhite = (idx: number) =>
    data[idx + 3] >= 12 &&
    data[idx] >= 246 &&
    data[idx + 1] >= 246 &&
    data[idx + 2] >= 246;

  // Verificar si las 4 esquinas son transparentes o blanco sólido
  const cornerIndices = [
    0,
    (width - 1) * 4,
    (height - 1) * width * 4,
    ((height - 1) * width + (width - 1)) * 4,
  ];

  const allCornersTransparent = cornerIndices.every(isPixelTransparent);
  const allCornersWhiteOrTransparent = cornerIndices.every(
    (idx) => isPixelTransparent(idx) || isPixelNearWhite(idx)
  );

  if (!allCornersTransparent && !allCornersWhiteOrTransparent) {
    return { sx: 0, sy: 0, sw: width, sh: height, trimmed: false };
  }

  const trimWhite = !allCornersTransparent && allCornersWhiteOrTransparent;

  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < height; y += 1) {
    const rowOffset = y * width * 4;
    for (let x = 0; x < width; x += 1) {
      const idx = rowOffset + x * 4;
      const isEmpty =
        isPixelTransparent(idx) || (trimWhite && isPixelNearWhite(idx));
      if (!isEmpty) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) {
    return { sx: 0, sy: 0, sw: width, sh: height, trimmed: false };
  }

  const rawW = maxX - minX + 1;
  const rawH = maxY - minY + 1;
  if (rawW < 8 || rawH < 8) {
    return { sx: 0, sy: 0, sw: width, sh: height, trimmed: false };
  }

  // Margen respirable del 2% para no cortar bordes anti-aliased
  const pad = Math.max(2, Math.round(Math.max(rawW, rawH) * 0.02));
  const sx = Math.max(0, minX - pad);
  const sy = Math.max(0, minY - pad);
  const ex = Math.min(width - 1, maxX + pad);
  const ey = Math.min(height - 1, maxY + pad);
  const sw = ex - sx + 1;
  const sh = ey - sy + 1;

  const areaRatio = (sw * sh) / (width * height);
  const trimmed = areaRatio < 0.94;

  return trimmed
    ? { sx, sy, sw, sh, trimmed: true }
    : { sx: 0, sy: 0, sw: width, sh: height, trimmed: false };
}

function renderScaledCanvas(
  source: HTMLCanvasElement,
  sx: number,
  sy: number,
  sw: number,
  sh: number,
  maxSide: number,
  fillWhiteBackground: boolean
): HTMLCanvasElement {
  const scale = Math.min(1, maxSide / Math.max(sw, sh));
  const targetW = Math.max(1, Math.round(sw * scale));
  const targetH = Math.max(1, Math.round(sh * scale));

  const out = document.createElement("canvas");
  out.width = targetW;
  out.height = targetH;

  const ctx = out.getContext("2d");
  if (!ctx) {
    throw new Error("No se pudo inicializar el procesador de imagen.");
  }

  if (fillWhiteBackground) {
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, targetW, targetH);
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(source, sx, sy, sw, sh, 0, 0, targetW, targetH);

  return out;
}

/**
 * Procesa cualquier imagen de logo (PNG, JPG, WEBP) en el navegador:
 * 1. Recorta márgenes vacíos excesivos manteniendo la proporción original.
 * 2. Escala a máximo 256px en su lado mayor.
 * 3. Exporta en image/webp (calidad 0.85 con transparencia) o fallback PNG/JPEG
 *    asegurando siempre un peso final menor a 80 KB.
 */
export async function processStoreLogoFile(
  file: File
): Promise<ProcessedLogoResult> {
  if (!file || file.size <= 0) {
    throw new Error(
      "El archivo seleccionado está vacío. Elige una imagen PNG, JPG o WEBP válida."
    );
  }

  const mime = (file.type || "").toLowerCase();
  const allowedMimes = new Set([
    "image/png",
    "image/jpeg",
    "image/jpg",
    "image/webp",
  ]);
  if (mime && !allowedMimes.has(mime)) {
    throw new Error(
      "Formato no compatible. Sube una imagen real en formato PNG, JPG o WEBP."
    );
  }

  // Verificar firma binaria real (magic bytes) para rechazar archivos falsos renombrados a .png/.jpg/.webp
  let headerBytes: Uint8Array;
  try {
    const headerBuffer = await file.slice(0, 16).arrayBuffer();
    headerBytes = new Uint8Array(headerBuffer);
  } catch {
    throw new Error(
      "No se pudo leer el archivo seleccionado. Intenta nuevamente con una imagen PNG, JPG o WEBP."
    );
  }

  const detectedMime = detectImageMimeFromMagicBytes(headerBytes);
  if (!detectedMime) {
    throw new Error(
      "El archivo seleccionado no es una imagen válida (PNG, JPG o WEBP). Aunque tenga extensión de imagen, su contenido no corresponde a una foto o logo real."
    );
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await loadHtmlImage(objectUrl);
    const natW = img.naturalWidth || img.width;
    const natH = img.naturalHeight || img.height;
    if (natW <= 0 || natH <= 0) {
      throw new Error("La imagen seleccionada no tiene dimensiones válidas.");
    }

    // 1. Canvas de trabajo (máx 1024px) para recortar márgenes rápido incluso con fotos de varios MB
    const workScale = Math.min(1, WORKING_MAX_SIDE_PX / Math.max(natW, natH));
    const workW = Math.max(1, Math.round(natW * workScale));
    const workH = Math.max(1, Math.round(natH * workScale));

    const workCanvas = document.createElement("canvas");
    workCanvas.width = workW;
    workCanvas.height = workH;
    const workCtx = workCanvas.getContext("2d", { willReadFrequently: true });
    if (!workCtx) {
      throw new Error("No se pudo inicializar el procesador de imagen.");
    }
    workCtx.imageSmoothingEnabled = true;
    workCtx.imageSmoothingQuality = "high";
    workCtx.drawImage(img, 0, 0, workW, workH);

    const bounds = detectTrimBounds(workCtx, workW, workH);

    // 2. Probar exportación WebP (con transparencia) primero; fallback PNG / JPEG si el navegador no soporta WebP
    const sideSteps = [MAX_LOGO_SIDE_PX, 210, 170, 140];
    const webpQualities = [0.85, 0.78, 0.7, 0.6];

    let bestDataUrl = "";
    let bestMime: ProcessedLogoResult["mimeType"] = "image/webp";
    let bestBytes = Number.POSITIVE_INFINITY;
    let bestWidth = MAX_LOGO_SIDE_PX;
    let bestHeight = MAX_LOGO_SIDE_PX;

    for (const side of sideSteps) {
      const transparentCanvas = renderScaledCanvas(
        workCanvas,
        bounds.sx,
        bounds.sy,
        bounds.sw,
        bounds.sh,
        side,
        false
      );

      // Intentar WebP con transparencia
      const probeWebp = transparentCanvas.toDataURL("image/webp", 0.85);
      const supportsWebp = probeWebp.startsWith("data:image/webp;base64,");

      if (supportsWebp) {
        for (const q of webpQualities) {
          const candidate =
            q === 0.85 ? probeWebp : transparentCanvas.toDataURL("image/webp", q);
          const bytes = getDataUrlBinaryBytes(candidate);
          if (bytes < bestBytes) {
            bestDataUrl = candidate;
            bestMime = "image/webp";
            bestBytes = bytes;
            bestWidth = transparentCanvas.width;
            bestHeight = transparentCanvas.height;
          }
          if (bytes <= TARGET_MAX_BYTES) {
            return {
              dataUrl: candidate,
              mimeType: "image/webp",
              bytes,
              sizeKB: Math.max(1, Math.round(bytes / 1024)),
              width: transparentCanvas.width,
              height: transparentCanvas.height,
              trimmedMargins: bounds.trimmed,
            };
          }
        }
      } else {
        // Fallback PNG con transparencia si el navegador no soporta exportar WebP
        const pngUrl = transparentCanvas.toDataURL("image/png");
        const pngBytes = getDataUrlBinaryBytes(pngUrl);
        if (pngBytes < bestBytes) {
          bestDataUrl = pngUrl;
          bestMime = "image/png";
          bestBytes = pngBytes;
          bestWidth = transparentCanvas.width;
          bestHeight = transparentCanvas.height;
        }
        if (pngBytes <= TARGET_MAX_BYTES) {
          return {
            dataUrl: pngUrl,
            mimeType: "image/png",
            bytes: pngBytes,
            sizeKB: Math.max(1, Math.round(pngBytes / 1024)),
            width: transparentCanvas.width,
            height: transparentCanvas.height,
            trimmedMargins: bounds.trimmed,
          };
        }
      }

      // Respaldo JPEG si PNG sin soporte WebP superó 80 KB
      const whiteCanvas = renderScaledCanvas(
        workCanvas,
        bounds.sx,
        bounds.sy,
        bounds.sw,
        bounds.sh,
        side,
        true
      );
      for (const q of [0.85, 0.75, 0.65]) {
        const jpgUrl = whiteCanvas.toDataURL("image/jpeg", q);
        const jpgBytes = getDataUrlBinaryBytes(jpgUrl);
        if (jpgBytes < bestBytes) {
          bestDataUrl = jpgUrl;
          bestMime = "image/jpeg";
          bestBytes = jpgBytes;
          bestWidth = whiteCanvas.width;
          bestHeight = whiteCanvas.height;
        }
        if (jpgBytes <= TARGET_MAX_BYTES) {
          return {
            dataUrl: jpgUrl,
            mimeType: "image/jpeg",
            bytes: jpgBytes,
            sizeKB: Math.max(1, Math.round(jpgBytes / 1024)),
            width: whiteCanvas.width,
            height: whiteCanvas.height,
            trimmedMargins: bounds.trimmed,
          };
        }
      }
    }

    if (!bestDataUrl) {
      throw new Error("No se pudo optimizar la imagen del logo.");
    }

    const finalCheck = validateSafeLogoDataUrl(bestDataUrl);
    if (!finalCheck.ok) {
      throw new Error(
        finalCheck.error ?? "No se pudo validar la imagen optimizada del logo."
      );
    }

    return {
      dataUrl: bestDataUrl,
      mimeType: bestMime,
      bytes: bestBytes,
      sizeKB: Math.max(1, Math.round(bestBytes / 1024)),
      width: bestWidth,
      height: bestHeight,
      trimmedMargins: bounds.trimmed,
    };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}
