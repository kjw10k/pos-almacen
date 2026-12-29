"use client";

export interface PreparedInvoiceFile {
  base64Data: string;
  mimeType: string;
  fileName: string;
  previewDataUrl: string | null;
  originalSizeKB: number;
  compressedSizeKB: number;
}

const MAX_DIMENSION = 1400;
const JPEG_QUALITY = 0.8;
const GRAYSCALE_CONTRAST = 1.25;
const MAX_PDF_BYTES = 10 * 1024 * 1024; // 10 MB

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        resolve(reader.result);
      } else {
        reject(new Error("No se pudo leer el archivo seleccionado."));
      }
    };
    reader.onerror = () =>
      reject(new Error("Error leyendo el archivo seleccionado."));
    reader.readAsDataURL(file);
  });
}

function stripDataUrlPrefix(dataUrl: string): string {
  const commaIdx = dataUrl.indexOf(",");
  return commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;
}

function loadHtmlImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("No se pudo decodificar la imagen."));
    img.src = src;
  });
}

/**
 * Comprime fotos de facturas en el navegador antes de subirlas para que el envío
 * sea rápido incluso en 4G móvil, manteniendo alta nitidez de texto para Gemini OCR.
 * Los archivos PDF se envían intactos (hasta 10 MB).
 */
export async function prepareInvoiceFile(
  file: File
): Promise<PreparedInvoiceFile> {
  const originalSizeKB = Math.max(1, Math.round(file.size / 1024));
  const mimeLower = (file.type || "").toLowerCase();

  // Caso 1: PDF
  if (
    mimeLower === "application/pdf" ||
    file.name.toLowerCase().endsWith(".pdf")
  ) {
    if (file.size > MAX_PDF_BYTES) {
      throw new Error(
        "El archivo PDF supera los 10 MB permitidos. Intenta con un archivo más liviano."
      );
    }
    const dataUrl = await readFileAsDataUrl(file);
    return {
      base64Data: stripDataUrlPrefix(dataUrl),
      mimeType: "application/pdf",
      fileName: file.name || "factura.pdf",
      previewDataUrl: null,
      originalSizeKB,
      compressedSizeKB: originalSizeKB,
    };
  }

  // Caso 2: Imagen (comprimir vía Canvas a máx 1800px JPEG 82%)
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await loadHtmlImage(objectUrl);
    const naturalW = img.naturalWidth || img.width;
    const naturalH = img.naturalHeight || img.height;

    const scale = Math.min(1, MAX_DIMENSION / Math.max(naturalW, naturalH));
    const targetW = Math.max(1, Math.round(naturalW * scale));
    const targetH = Math.max(1, Math.round(naturalH * scale));

    const canvas = document.createElement("canvas");
    canvas.width = targetW;
    canvas.height = targetH;

    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error("Canvas 2D no disponible.");
    }

    // Fondo blanco limpio para PNG con transparencia
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, targetW, targetH);
    ctx.drawImage(img, 0, 0, targetW, targetH);

    // Convertir a escala de grises de alto contraste (píxel a píxel, compatible con iOS Safari y Android)
    const imageData = ctx.getImageData(0, 0, targetW, targetH);
    const data = imageData.data;
    for (let i = 0; i < data.length; i += 4) {
      const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
      const contrasted = Math.max(
        0,
        Math.min(255, Math.round((lum - 128) * GRAYSCALE_CONTRAST + 128))
      );
      data[i] = contrasted;
      data[i + 1] = contrasted;
      data[i + 2] = contrasted;
    }
    ctx.putImageData(imageData, 0, 0);

    const compressedDataUrl = canvas.toDataURL("image/jpeg", JPEG_QUALITY);
    const base64Data = stripDataUrlPrefix(compressedDataUrl);
    const compressedBytes = Math.ceil((base64Data.length * 3) / 4);
    const compressedSizeKB = Math.max(1, Math.round(compressedBytes / 1024));

    return {
      base64Data,
      mimeType: "image/jpeg",
      fileName: file.name.replace(/\.[^.]+$/, "") + ".jpg",
      previewDataUrl: compressedDataUrl,
      originalSizeKB,
      compressedSizeKB,
    };
  } catch {
    // Fallback para formatos como HEIC que el navegador no siempre decodifica en Canvas
    // pero que Gemini 4 Hydrogen sí soporta nativamente.
    if (file.size > MAX_PDF_BYTES) {
      throw new Error(
        "La imagen supera los 10 MB y no pudo comprimirse. Intenta tomar otra foto."
      );
    }
    const dataUrl = await readFileAsDataUrl(file);
    const fallbackMime = mimeLower.startsWith("image/")
      ? mimeLower
      : "image/jpeg";
    return {
      base64Data: stripDataUrlPrefix(dataUrl),
      mimeType: fallbackMime,
      fileName: file.name || "factura.jpg",
      previewDataUrl: fallbackMime === "image/heic" ? null : dataUrl,
      originalSizeKB,
      compressedSizeKB: originalSizeKB,
    };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}
