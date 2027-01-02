import { randomUUID } from "node:crypto";
import {
  createS3Client,
  DeleteObjectCommand,
  GetObjectCommand,
  getS3Config,
  PutObjectCommand,
} from "@larity/infra/s3";
import { Elysia } from "elysia";
import sharp from "sharp";
import { z } from "zod";
import { createControlLogger } from "../../../logger";

const MAX_BYTES = 10 * 1024 * 1024;
const MAX_PIXELS = 32_000_000;
const MAX_ACTIVE_UPLOADS = 2;
const IMAGE_EDGE = 768;
const imagePrefix = "/profile-images/";
const log = createControlLogger("profile-images");
const uuid = z.uuid();
const scopeSchema = z.enum(["account", "workspace", "client", "contact"]);
interface ImageOwner {
  ownerId: string;
  scope: z.infer<typeof scopeSchema>;
}

function ownerPrefix(owner: ImageOwner) {
  return `${imagePrefix}${owner.scope}/${owner.ownerId}/`;
}

function storageKey(path: string) {
  return `${path.slice(1)}.webp`;
}
let activeUploads = 0;
let client: ReturnType<typeof createS3Client> | undefined;

function storage() {
  const config = getS3Config();
  client ??= createS3Client(config);
  return {
    client,
    bucket: process.env.S3_IMAGES_BUCKET?.trim() || config.bucket,
  };
}

export class ImageUploadError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

async function readUpload(request: Request) {
  if (Number(request.headers.get("content-length")) > MAX_BYTES) {
    throw new ImageUploadError("Choose an image under 10 MB.", 413);
  }
  const reader = request.body?.getReader();
  if (!reader) {
    throw new ImageUploadError("Choose an image to upload.", 400);
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      size += value.byteLength;
      if (size > MAX_BYTES) {
        await reader.cancel();
        throw new ImageUploadError("Choose an image under 10 MB.", 413);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, size);
}

export async function optimizeSettingsImage(input: Buffer) {
  const source = sharp(input, {
    limitInputPixels: MAX_PIXELS,
    failOn: "error",
  });
  try {
    const { format, pages, width, height } = await source.metadata();
    if (
      !(format && ["jpeg", "png", "webp"].includes(format)) ||
      (pages ?? 1) > 1 ||
      !width ||
      !height ||
      width * height > MAX_PIXELS
    ) {
      throw new Error("Unsupported image");
    }
    return await source
      .autoOrient()
      .resize(IMAGE_EDGE, IMAGE_EDGE, {
        fit: "inside",
        withoutEnlargement: true,
      })
      .webp({ lossless: true, effort: 4 })
      .toBuffer();
  } catch {
    throw new ImageUploadError(
      "Choose a valid, still JPEG, PNG, or WebP image up to 32 megapixels.",
      400
    );
  }
}

export async function storeSettingsImage(request: Request, owner: ImageOwner) {
  if (activeUploads >= MAX_ACTIVE_UPLOADS) {
    throw new ImageUploadError(
      "Image uploads are busy. Try again shortly.",
      429
    );
  }
  activeUploads += 1;
  try {
    const body = await optimizeSettingsImage(await readUpload(request));
    const path = `${ownerPrefix(owner)}${randomUUID()}`;
    const { client: s3, bucket } = storage();
    await s3.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: storageKey(path),
        Body: body,
        ContentType: "image/webp",
      })
    );
    return path;
  } finally {
    activeUploads -= 1;
  }
}

export async function removeSettingsImage(
  owner: ImageOwner,
  path?: string | null
) {
  const prefix = ownerPrefix(owner);
  if (
    !(
      path?.startsWith(prefix) &&
      uuid.safeParse(path.slice(prefix.length)).success
    )
  ) {
    return;
  }
  try {
    const { client: s3, bucket } = storage();
    await s3.send(
      new DeleteObjectCommand({ Bucket: bucket, Key: storageKey(path) })
    );
  } catch (error) {
    log.warn({ err: error }, "Could not remove profile image");
  }
}

export const settingsImageRoutes = new Elysia().get(
  "/profile-images/:scope/:ownerId/:id",
  async ({ params, set }) => {
    const { client: s3, bucket } = storage();
    try {
      const object = await s3.send(
        new GetObjectCommand({
          Bucket: bucket,
          Key: storageKey(`${ownerPrefix(params)}${params.id}`),
        })
      );
      if (object.Body) {
        return new Response(object.Body.transformToWebStream(), {
          headers: {
            "Content-Type": "image/webp",
            "Cache-Control": "public, max-age=86400, immutable",
            "X-Content-Type-Options": "nosniff",
          },
        });
      }
    } catch (error) {
      if (!(error instanceof Error) || error.name !== "NoSuchKey") {
        throw error;
      }
    }
    set.status = 404;
  },
  {
    params: z.object({
      id: uuid,
      scope: scopeSchema,
      ownerId: z.string().regex(/^[a-zA-Z0-9-]{1,64}$/),
    }),
  }
);
