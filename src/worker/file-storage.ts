import {
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import type { Env } from "./types";

export interface FileStorage {
  put(key: string, bytes: Uint8Array, contentType: string): Promise<void>;
  get(key: string): Promise<ReadableStream<Uint8Array> | null>;
  delete(key: string): Promise<void>;
  deleteExpiredFiles(now: number, limit: number): Promise<number>;
}

class NeonObjectStorage implements FileStorage {
  private readonly client: S3Client;
  private readonly bucket: string;

  constructor(env: Env) {
    const endpoint = env.AWS_ENDPOINT_URL_S3;
    const region = env.AWS_REGION;
    const accessKeyId = env.AWS_ACCESS_KEY_ID;
    const secretAccessKey = env.AWS_SECRET_ACCESS_KEY;
    this.bucket = env.NEON_STORAGE_BUCKET ?? "";

    if (!endpoint || !region || !accessKeyId || !secretAccessKey || !this.bucket) {
      throw new Error("Neon Object Storage is not configured.");
    }

    this.client = new S3Client({
      endpoint,
      region,
      credentials: { accessKeyId, secretAccessKey },
      forcePathStyle: true,
      requestChecksumCalculation: "WHEN_REQUIRED",
    });
  }

  async put(key: string, bytes: Uint8Array, contentType: string): Promise<void> {
    await this.client.send(new PutObjectCommand({
      Bucket: this.bucket,
      Key: key,
      Body: bytes,
      ContentType: contentType,
    }));
  }

  async get(key: string): Promise<ReadableStream<Uint8Array> | null> {
    try {
      const result = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
      return result.Body?.transformToWebStream() ?? null;
    } catch (error) {
      const s3Error = error as { name?: string; $metadata?: { httpStatusCode?: number } };
      if (s3Error?.name === "NoSuchKey" || s3Error?.$metadata?.httpStatusCode === 404) return null;
      throw error;
    }
  }

  async delete(key: string): Promise<void> {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }

  async deleteExpiredFiles(now: number, limit: number): Promise<number> {
    const expiredKeys: string[] = [];
    let continuationToken: string | undefined;

    while (expiredKeys.length < limit) {
      const result = await this.client.send(new ListObjectsV2Command({
        Bucket: this.bucket,
        Prefix: "jobs/",
        MaxKeys: 1000,
        ContinuationToken: continuationToken,
      }));
      let reachedUnexpired = false;
      for (const item of result.Contents ?? []) {
        const key = item.Key;
        if (!key) continue;
        const match = /^jobs\/(\d{10})\/[0-9a-f-]+$/i.exec(key);
        if (!match) continue;
        if (Number(match[1]) > now) {
          reachedUnexpired = true;
          break;
        }
        expiredKeys.push(key);
        if (expiredKeys.length >= limit) break;
      }
      if (reachedUnexpired || !result.IsTruncated || !result.NextContinuationToken) break;
      continuationToken = result.NextContinuationToken;
    }

    if (!expiredKeys.length) return 0;
    const deleted = await this.client.send(new DeleteObjectsCommand({
      Bucket: this.bucket,
      Delete: { Objects: expiredKeys.map((Key) => ({ Key })), Quiet: true },
    }));
    if (deleted.Errors?.length) throw new Error("Neon Object Storage could not delete all expired files.");
    return expiredKeys.length;
  }
}

const testOverrides = new WeakMap<object, FileStorage>();
const productionStores = new WeakMap<object, FileStorage>();

export function setFileStorageOverride(env: object, storage: FileStorage): void {
  testOverrides.set(env, storage);
}

export function getFileStorage(env: Env): FileStorage {
  const override = testOverrides.get(env);
  if (override) return override;

  const cached = productionStores.get(env);
  if (cached) return cached;

  const storage = new NeonObjectStorage(env);
  productionStores.set(env, storage);
  return storage;
}
