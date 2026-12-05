import type { FileStorage } from "./file-storage";

interface StoredFile {
  bytes: Uint8Array;
  contentType: string;
}

export class MemoryFileStorage implements FileStorage {
  private readonly objects = new Map<string, StoredFile>();

  async put(key: string, bytes: Uint8Array, contentType: string): Promise<void> {
    this.objects.set(key, { bytes: bytes.slice(), contentType });
  }

  async get(key: string): Promise<ReadableStream<Uint8Array> | null> {
    const file = this.objects.get(key);
    if (!file) return null;
    const bytes = file.bytes.slice();
    return new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes);
        controller.close();
      },
    });
  }

  async delete(key: string): Promise<void> {
    this.objects.delete(key);
  }

  async deleteExpiredFiles(now: number, limit: number): Promise<number> {
    const expiredKeys = [...this.objects.keys()]
      .filter((key) => {
        const match = /^jobs\/(\d{10})\/[0-9a-f-]+$/i.exec(key);
        return match !== null && Number(match[1]) <= now;
      })
      .sort()
      .slice(0, limit);
    for (const key of expiredKeys) this.objects.delete(key);
    return expiredKeys.length;
  }

  has(key: string): boolean {
    return this.objects.has(key);
  }

  clear(): void {
    this.objects.clear();
  }
}

export const testFileStorage = new MemoryFileStorage();
