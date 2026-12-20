import {
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { vi } from "vitest";

type Stored = { body: string; etag: string };

function metaError(name: string, status: number, message = name): Error {
  const err = new Error(message);
  err.name = name;
  (err as Error & { $metadata: { httpStatusCode: number } }).$metadata = {
    httpStatusCode: status,
  };
  return err;
}

/**
 * In-memory stand-in for the private R2 bucket. Sends never leave the process.
 */
export class FakeR2 {
  objects = new Map<string, Stored>();
  failPuts = 0;
  listError: string | null = null;
  private etagSeq = 1;

  reset() {
    this.objects.clear();
    this.failPuts = 0;
    this.listError = null;
    this.etagSeq = 1;
  }

  seed(key: string, body = "bytes") {
    this.objects.set(key, { body, etag: this.nextEtag() });
  }

  private nextEtag() {
    const etag = `"etag-${this.etagSeq}"`;
    this.etagSeq += 1;
    return etag;
  }

  async send(command: { input?: Record<string, unknown> }): Promise<unknown> {
    const input = command.input ?? {};
    const bucket = input.Bucket;
    if (bucket !== "test-bucket") {
      throw new Error(`Refusing to touch bucket ${String(bucket)}`);
    }

    if (command instanceof GetObjectCommand) {
      const key = String(input.Key);
      const object = this.objects.get(key);
      if (!object) throw metaError("NoSuchKey", 404, "NotFound");
      return {
        ETag: object.etag,
        Body: { transformToString: async () => object.body },
      };
    }

    if (command instanceof PutObjectCommand) {
      const key = String(input.Key);
      if (this.failPuts > 0) {
        this.failPuts -= 1;
        throw metaError("PreconditionFailed", 412, "Precondition Failed");
      }
      const current = this.objects.get(key);
      if (input.IfNoneMatch === "*" && current) {
        throw metaError("PreconditionFailed", 412, "Precondition Failed");
      }
      if (typeof input.IfMatch === "string") {
        if (!current || current.etag !== input.IfMatch) {
          throw metaError("PreconditionFailed", 412, "Precondition Failed");
        }
      }
      const body =
        typeof input.Body === "string" ? input.Body : String(input.Body ?? "");
      const etag = this.nextEtag();
      this.objects.set(key, { body, etag });
      return { ETag: etag };
    }

    if (command instanceof ListObjectsV2Command) {
      if (this.listError) throw new Error(this.listError);
      const prefix = String(input.Prefix ?? "");
      const keys = [...this.objects.keys()].filter((key) => key.startsWith(prefix));
      return {
        Contents: keys.map((Key) => ({ Key })),
        IsTruncated: false,
      };
    }

    if (command instanceof DeleteObjectsCommand) {
      const objects =
        (input.Delete as { Objects?: { Key?: string }[] } | undefined)?.Objects ??
        [];
      const deleted = [];
      for (const object of objects) {
        if (!object.Key) continue;
        this.objects.delete(object.Key);
        deleted.push({ Key: object.Key });
      }
      return { Deleted: deleted, Errors: [] };
    }

    if (command instanceof DeleteObjectCommand) {
      const key = String(input.Key);
      this.objects.delete(key);
      return {};
    }

    throw new Error(`Unexpected R2 command ${command.constructor.name}`);
  }
}

export function installFakeR2() {
  const fake = new FakeR2();
  let proto: object = S3Client.prototype;
  while (proto && proto !== Object.prototype) {
    if (Object.prototype.hasOwnProperty.call(proto, "send")) break;
    proto = Object.getPrototypeOf(proto);
  }
  const spy = vi
    .spyOn(proto as { send: (command: unknown) => Promise<unknown> }, "send")
    .mockImplementation((command: unknown) => fake.send(command as never));
  return { fake, spy };
}
