export interface PrintFileType {
  contentType: "application/pdf" | "image/jpeg" | "image/png";
  extension: "pdf" | "jpg" | "png";
}

const signatures: readonly { prefix: readonly number[]; type: PrintFileType }[] = [
  { prefix: [0x25, 0x50, 0x44, 0x46, 0x2d], type: { contentType: "application/pdf", extension: "pdf" } },
  { prefix: [0xff, 0xd8, 0xff], type: { contentType: "image/jpeg", extension: "jpg" } },
  { prefix: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], type: { contentType: "image/png", extension: "png" } },
];

export function detectPrintFileType(bytes: Uint8Array): PrintFileType | null {
  for (const signature of signatures) {
    if (bytes.length < signature.prefix.length) continue;
    if (signature.prefix.every((byte, index) => bytes[index] === byte)) return signature.type;
  }
  return null;
}
