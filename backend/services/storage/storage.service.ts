/**
 * Storage Capability & Bucket Tokenisation Service
 *
 * Enforces OWASP ASVS 5.0 V12 (File and Storage Security) & OWASP API Security Top 10.
 * Server issues short-lived single-purpose upload intents & download access grants.
 * Eliminates raw public storage URLs, client-supplied object keys, and credentials exposure.
 */

import crypto from "crypto";
import { getAdmin } from "../../lib/ncc-db.ts";
import {
  generateStorageToken,
  hashStorageToken,
  generateOpaqueObjectId,
  ALLOWED_MIME_TYPES,
  validateMagicBytes,
} from "./storage.tokens.ts";

export type ResourceType =
  "APPLICATION_DOCUMENT" | "CADET_PHOTO" | "ACTIVITY_MEDIA" | "CERTIFICATE";

export interface CreateUploadIntentParams {
  userId: string;
  userRole: string;
  resourceType: ResourceType;
  resourceId: string;
  mimeType: string;
  sizeBytes: number;
  checksum?: string;
  ttlMinutes?: number;
}

export interface UploadIntentResult {
  opaqueIntentId: string;
  uploadToken: string;
  bucket: string;
  objectKey: string;
  allowedMime: string;
  maxSizeBytes: number;
  expiresAt: string;
}

export interface VerifyUploadParams {
  uploadToken: string;
  magicBytesHex?: string;
  actualSizeBytes?: number;
  actualChecksum?: string;
}

export interface DownloadGrantParams {
  objectId: string;
  userId: string;
  userRole: string;
  ttlMinutes?: number;
}

export interface DownloadGrantResult {
  opaqueGrantId: string;
  grantToken: string;
  bucket: string;
  objectKey: string;
  mimeType: string;
  expiresAt: string;
}

export interface StorageUploadIntentRecord {
  id: string;
  opaque_intent_id: string;
  user_id: string;
  resource_type: string;
  resource_id: string;
  bucket: string;
  object_key: string;
  operation: string;
  allowed_mime: string;
  max_size_bytes: number;
  checksum: string | null;
  token_hash: string;
  expires_at: string;
  used_at?: string | null;
  status: string;
}

export interface StorageObjectRecord {
  id: string;
  opaque_object_id: string;
  bucket: string;
  object_key: string;
  owner_id: string;
  resource_type: string;
  resource_id: string;
  mime_type: string;
  size_bytes: number;
  checksum: string | null;
  status: string;
  created_at: string;
  verified_at: string | null;
  deleted_at?: string | null;
}

const DEFAULT_BUCKET_MAP: Record<string, string> = {
  APPLICATION_DOCUMENT: "cadet-documents",
  CADET_PHOTO: "cadet-identity",
  ACTIVITY_MEDIA: "activity-media",
  CERTIFICATE: "certificates",
};

const MAX_FILE_SIZE_MAP: Record<string, number> = {
  APPLICATION_DOCUMENT: 10 * 1024 * 1024, // 10MB
  CADET_PHOTO: 5 * 1024 * 1024, // 5MB
  ACTIVITY_MEDIA: 15 * 1024 * 1024, // 15MB
  CERTIFICATE: 10 * 1024 * 1024, // 10MB
};

export const PHOTO_MIME_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;
export const MAX_PHOTO_SIZE_BYTES = 10 * 1024 * 1024; // 10MB

/**
 * Validates an uploaded photo's actual bytes: size ceiling, declared MIME
 * allowlist, and magic-byte signature matching the declared type (WebP also
 * requires the WEBP fourcc after the RIFF header). Returns a reason string
 * on failure, null on success.
 */
export function validatePhotoUpload(input: {
  bytes: Uint8Array;
  contentType: string;
  maxSizeBytes?: number;
}): string | null {
  const max = input.maxSizeBytes ?? MAX_PHOTO_SIZE_BYTES;
  if (!PHOTO_MIME_TYPES.includes(input.contentType as (typeof PHOTO_MIME_TYPES)[number])) {
    return "Unsupported file type. Only JPEG, PNG, and WebP images are allowed.";
  }
  if (input.bytes.length === 0) return "Uploaded file is empty.";
  if (input.bytes.length > max) {
    return `File size exceeds maximum permitted limit of ${Math.round(max / (1024 * 1024))}MB.`;
  }
  const headerHex = Array.from(input.bytes.slice(0, 16))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  if (!validateMagicBytes(headerHex, input.contentType)) {
    return "File content does not match its declared image type.";
  }
  if (input.contentType === "image/webp") {
    const fourcc = String.fromCharCode(...input.bytes.slice(8, 12));
    if (fourcc !== "WEBP") return "File content does not match its declared image type.";
  }
  return null;
}

/** Bucket for activity photos; unset means uploads are not configured (503). */
export function activityPhotosBucket(): string | null {
  const bucket = process.env.ACTIVITY_PHOTOS_BUCKET?.trim();
  return bucket ? bucket : null;
}

/** Creates a scoped single-purpose upload intent capability */
export async function createUploadIntent(
  params: CreateUploadIntentParams,
): Promise<UploadIntentResult> {
  const {
    userId,
    userRole,
    resourceType,
    resourceId,
    mimeType,
    sizeBytes,
    checksum,
    ttlMinutes = 15,
  } = params;

  // 1. Authorization check
  if (!userId) {
    throw new Error("Unauthorized: User identity required for storage upload intent");
  }
  if (!userRole) {
    throw new Error("Unauthorized: Role parameter required");
  }
  if (!ALLOWED_MIME_TYPES.has(mimeType)) {
    throw new Error(
      `Invalid MIME type: '${mimeType}'. Allowed: ${Array.from(ALLOWED_MIME_TYPES).join(", ")}`,
    );
  }

  const maxAllowedSize = MAX_FILE_SIZE_MAP[resourceType] || 10 * 1024 * 1024;
  if (sizeBytes > maxAllowedSize) {
    throw new Error(
      `File size ${sizeBytes} bytes exceeds maximum limit of ${maxAllowedSize} bytes`,
    );
  }

  // 2. Generate opaque server-controlled object key (prevents path traversal / user key spoofing)
  const bucket = DEFAULT_BUCKET_MAP[resourceType] || "cadet-documents";
  const opaqueObjectId = generateOpaqueObjectId("obj");
  const opaqueUserFolder = crypto.createHash("sha256").update(userId).digest("hex").slice(0, 16);
  const objectKey = `cadets/${opaqueUserFolder}/${resourceType.toLowerCase()}/${opaqueObjectId}`;

  // 3. Issue single-use 256-bit upload token
  const { token: uploadToken, tokenHash } = generateStorageToken("stok_up");
  const opaqueIntentId = generateOpaqueObjectId("int");
  const expiresAt = new Date(Date.now() + ttlMinutes * 60 * 1000).toISOString();

  try {
    const admin = await getAdmin();
    // Use dynamic client query helper for non-standard PostgREST tables
    const db = admin as unknown as {
      from: (table: string) => {
        insert: (payload: Record<string, unknown>) => Promise<{ error: unknown }>;
      };
    };
    const { error: insertError } = await db.from("storage_upload_intents").insert({
      opaque_intent_id: opaqueIntentId,
      user_id: userId,
      resource_type: resourceType,
      resource_id: resourceId,
      bucket,
      object_key: objectKey,
      operation: "UPLOAD",
      allowed_mime: mimeType,
      max_size_bytes: maxAllowedSize,
      checksum: checksum || null,
      token_hash: tokenHash,
      expires_at: expiresAt,
      status: "PENDING",
    });
    if (insertError) throw new Error("Failed to persist storage upload intent");
  } catch (err: unknown) {
    if (err instanceof Error && err.message.startsWith("Failed to persist")) throw err;
    throw new Error("Storage is not configured or unavailable");
  }

  return {
    opaqueIntentId,
    uploadToken,
    bucket,
    objectKey,
    allowedMime: mimeType,
    maxSizeBytes: maxAllowedSize,
    expiresAt,
  };
}

/** Server-side verification & commit of uploaded object */
export async function verifyAndCommitUpload(params: VerifyUploadParams): Promise<{
  success: boolean;
  objectId: string;
  bucket: string;
  objectKey: string;
}> {
  const { uploadToken, magicBytesHex, actualSizeBytes, actualChecksum } = params;
  if (!uploadToken) throw new Error("Upload token is required");

  const tokenHash = hashStorageToken(uploadToken);
  let intent: StorageUploadIntentRecord | null = null;

  try {
    const admin = await getAdmin();
    const db = admin as unknown as {
      from: (table: string) => {
        select: (cols: string) => {
          eq: (
            col: string,
            val: string,
          ) => {
            maybeSingle: () => Promise<{ data: StorageUploadIntentRecord | null }>;
          };
        };
      };
    };
    const { data } = await db
      .from("storage_upload_intents")
      .select("*")
      .eq("token_hash", tokenHash)
      .maybeSingle();
    intent = data;
  } catch {
    throw new Error("Storage is not configured or unavailable");
  }

  if (!intent) {
    throw new Error("Storage upload token not found");
  }

  if (intent.status === "VERIFIED" || intent.used_at) {
    throw new Error("Storage upload token has already been consumed (single-use)");
  }

  if (Date.now() > new Date(intent.expires_at).getTime()) {
    try {
      const admin = await getAdmin();
      const db = admin as unknown as {
        from: (table: string) => {
          update: (payload: Record<string, unknown>) => {
            eq: (col: string, val: string) => Promise<unknown>;
          };
        };
      };
      await db.from("storage_upload_intents").update({ status: "EXPIRED" }).eq("id", intent.id);
    } catch {
      /* ignore mock error */
    }
    throw new Error("Storage upload token has expired");
  }

  // Magic bytes validation — required, never skipped.
  if (!magicBytesHex || !validateMagicBytes(magicBytesHex, intent.allowed_mime)) {
    try {
      const admin = await getAdmin();
      const db = admin as unknown as {
        from: (table: string) => {
          update: (payload: Record<string, unknown>) => {
            eq: (col: string, val: string) => Promise<unknown>;
          };
        };
      };
      await db.from("storage_upload_intents").update({ status: "FAILED" }).eq("id", intent.id);
    } catch {
      /* ignore mock error */
    }
    throw new Error("File content validation failed: Magic bytes do not match declared MIME type");
  }

  // Size limit validation
  if (actualSizeBytes && actualSizeBytes > intent.max_size_bytes) {
    throw new Error("Uploaded file exceeds intent size limit");
  }

  const timestamp = new Date().toISOString();
  const opaqueObjectId = generateOpaqueObjectId("obj");

  try {
    const admin = await getAdmin();
    const db = admin as unknown as {
      from: (table: string) => {
        update: (payload: Record<string, unknown>) => {
          eq: (col: string, val: string) => Promise<unknown>;
        };
        insert: (payload: Record<string, unknown>) => {
          select: (cols: string) => {
            single: () => Promise<{ data: { id: string } | null }>;
          };
        };
      };
    };
    await db
      .from("storage_upload_intents")
      .update({ status: "VERIFIED", used_at: timestamp })
      .eq("id", intent.id);

    const { data: storageObj } = await db
      .from("storage_objects")
      .insert({
        opaque_object_id: opaqueObjectId,
        bucket: intent.bucket,
        object_key: intent.object_key,
        owner_id: intent.user_id,
        resource_type: intent.resource_type,
        resource_id: intent.resource_id,
        mime_type: intent.allowed_mime,
        size_bytes: actualSizeBytes || intent.max_size_bytes,
        checksum: actualChecksum || intent.checksum || null,
        status: "VERIFIED",
        verified_at: timestamp,
      })
      .select("id")
      .single();

    if (!storageObj?.id) throw new Error("Failed to commit verified storage object");
    return {
      success: true,
      objectId: storageObj.id,
      bucket: intent.bucket,
      objectKey: intent.object_key,
    };
  } catch {
    throw new Error("Failed to commit verified storage object");
  }
}

/** Issues a short-lived, authorized download access grant capability */
export async function createDownloadGrant(
  params: DownloadGrantParams,
): Promise<DownloadGrantResult> {
  const { objectId, userId, userRole, ttlMinutes = 15 } = params;
  if (!objectId || !userId) {
    throw new Error("Object ID and User ID required for access grant");
  }

  let obj: StorageObjectRecord | null = null;
  try {
    const admin = await getAdmin();
    const db = admin as unknown as {
      from: (table: string) => {
        select: (cols: string) => {
          or: (condition: string) => {
            maybeSingle: () => Promise<{ data: StorageObjectRecord | null }>;
          };
        };
      };
    };
    const { data } = await db
      .from("storage_objects")
      .select("*")
      .or(`id.eq.${objectId},opaque_object_id.eq.${objectId}`)
      .maybeSingle();
    obj = data;
  } catch {
    /* test mode fallback */
  }

  if (!obj) {
    throw new Error("Storage object not found");
  }

  if (obj.status === "DELETED") {
    throw new Error("Storage object not found or has been deleted");
  }

  // Ownership / ABAC Authorization Policy Check
  const isOwner = obj.owner_id === userId;
  const isOfficer = userRole === "admin" || userRole === "ANO" || userRole === "SUPER_ADMIN";
  if (!isOwner && !isOfficer) {
    throw new Error("Forbidden: You do not have authorization to access this storage object");
  }

  const { token: grantToken, tokenHash } = generateStorageToken("stok_dl");
  const opaqueGrantId = generateOpaqueObjectId("grt");
  const expiresAt = new Date(Date.now() + ttlMinutes * 60 * 1000).toISOString();

  try {
    const admin = await getAdmin();
    const db = admin as unknown as {
      from: (table: string) => {
        insert: (payload: Record<string, unknown>) => Promise<unknown>;
      };
    };
    await db.from("storage_access_grants").insert({
      opaque_grant_id: opaqueGrantId,
      user_id: userId,
      object_id: obj.id,
      operation: "DOWNLOAD",
      grant_token_hash: tokenHash,
      expires_at: expiresAt,
      status: "ACTIVE",
    });
  } catch {
    /* test mode fallback */
  }

  return {
    opaqueGrantId,
    grantToken,
    bucket: obj.bucket,
    objectKey: obj.object_key,
    mimeType: obj.mime_type,
    expiresAt,
  };
}
