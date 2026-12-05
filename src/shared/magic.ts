export interface PrintFileType {
  contentType: string;
  extension: string;
}

const signatures: readonly { prefix: readonly number[]; type: PrintFileType }[] = [
  { prefix: [0x25, 0x50, 0x44, 0x46, 0x2d], type: { contentType: "application/pdf", extension: "pdf" } },
  { prefix: [0xff, 0xd8, 0xff], type: { contentType: "image/jpeg", extension: "jpg" } },
  { prefix: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], type: { contentType: "image/png", extension: "png" } },
  { prefix: [0x47, 0x49, 0x46, 0x38, 0x37, 0x61], type: { contentType: "image/gif", extension: "gif" } },
  { prefix: [0x47, 0x49, 0x46, 0x38, 0x39, 0x61], type: { contentType: "image/gif", extension: "gif" } },
  { prefix: [0x42, 0x4d], type: { contentType: "image/bmp", extension: "bmp" } },
];

const EXTENSION_MIME_MAP: Record<string, string> = {
  pdf: "application/pdf",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
  txt: "text/plain; charset=utf-8",
  log: "text/plain; charset=utf-8",
  md: "text/plain; charset=utf-8",
  csv: "text/csv; charset=utf-8",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ppt: "application/vnd.ms-powerpoint",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  zip: "application/zip",
  rar: "application/vnd.rar",
  "7z": "application/x-7z-compressed",
};

const BROWSER_PRINTABLE_TYPES = new Set([
  "application/pdf",
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp",
  "image/bmp",
  "text/plain",
  "text/csv",
]);

function safeExtension(fileName?: string): string {
  if (!fileName) return "bin";
  const lastDot = fileName.lastIndexOf(".");
  if (lastDot < 0 || lastDot === fileName.length - 1) return "bin";
  const cleaned = fileName.slice(lastDot + 1).toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 12);
  return cleaned || "bin";
}

function isWebp(bytes: Uint8Array): boolean {
  return bytes.length >= 12
    && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50;
}

export function isBrowserPrintable(contentType: string): boolean {
  const baseType = contentType.split(";", 1)[0].trim().toLowerCase();
  return BROWSER_PRINTABLE_TYPES.has(baseType);
}

export function detectPrintFileType(bytes: Uint8Array, fileName?: string): PrintFileType | null {
  if (!bytes.length) return null;
  for (const signature of signatures) {
    if (bytes.length < signature.prefix.length) continue;
    if (signature.prefix.every((byte, index) => bytes[index] === byte)) return signature.type;
  }
  if (isWebp(bytes)) return { contentType: "image/webp", extension: "webp" };

  const extension = safeExtension(fileName);
  const contentType = EXTENSION_MIME_MAP[extension] ?? "application/octet-stream";
  return { contentType, extension };
}
