export function normalizeText(str: string): string {
  return str
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

export function parseIntField(val: string): number {
  const digits = val.replace(/[^\d]/g, "");
  return digits ? Number.parseInt(digits, 10) : 0;
}
