import { createFileRoute } from "@tanstack/react-router";
import { getAdmin, json } from "@backend/lib/ncc-db";
import { extractClientIp } from "@backend/lib/validation.schemas";

/**
 * Activity photo upload (multipart/form-data: file, activity_id, caption?).
 *
 * - Auth required: officer, or cadet session linked to a cadet record
 *   (uploader identity is taken from the session, never the request body).
 * - Actual bytes are validated (size ceiling + magic bytes) via
 *   storage.service validatePhotoUpload before anything is stored.
 * - Storage must be configured: ACTIVITY_PHOTOS_BUCKET (private Supabase
 *   Storage bucket) plus SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY. When the
 *   bucket env is unset this fails honestly with 503 — no fake presigned
 *   URLs or placeholder success.
 * - The activity_photos row is inserted only AFTER a successful upload
 *   (status 'verified', photo_url = private object path). If the DB insert
 *   fails, the uploaded object is removed (cleanup) and the request fails.
 *
 * Breaking change: the previous JSON body returning placeholder presigned
 * POST fields is gone; clients must send the file as multipart form data.
 */
const EXT_BY_MIME: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

export const Route = createFileRoute("/api/v1/photos")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const { requireCadetSession, requireOfficer } =
          await import("@backend/lib/cadet-registry.server");
        const { activityPhotosBucket, validatePhotoUpload, MAX_PHOTO_SIZE_BYTES } =
          await import("@backend/services/storage/storage.service");

        // Auth + ownership identity from the session.
        const officerGate = await requireOfficer(request);
        let uploaderId: string | null = null;
        let actorRole: string | undefined;
        if (officerGate.ok) {
          uploaderId = officerGate.actorId || officerGate.officerName || "officer";
          actorRole = officerGate.role;
        } else {
          const cadetGate = await requireCadetSession(request);
          if (!cadetGate.ok) {
            return json({ success: false, error: "Authentication required" }, 401);
          }
          if (!cadetGate.cadetId) {
            return json({ success: false, error: "Session is not linked to a cadet record." }, 403);
          }
          uploaderId = cadetGate.cadetId;
          actorRole = cadetGate.role;
        }

        const bucket = activityPhotosBucket();
        if (!bucket) {
          return json(
            {
              success: false,
              error:
                "Photo storage is not configured. Set ACTIVITY_PHOTOS_BUCKET to a private Supabase Storage bucket (with SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY) to enable uploads.",
              code: "STORAGE_NOT_CONFIGURED",
            },
            503,
          );
        }

        let form: FormData;
        try {
          form = await request.formData();
        } catch {
          return json(
            {
              success: false,
              error: "Expected multipart/form-data with file and activity_id.",
              code: "INVALID_BODY",
            },
            400,
          );
        }
        const file = form.get("file");
        const activityId = String(form.get("activity_id") || "").trim();
        const caption = String(form.get("caption") || "")
          .trim()
          .slice(0, 300);
        if (!(file instanceof File) || !activityId) {
          return json(
            { success: false, error: "file and activity_id are required.", code: "INVALID_BODY" },
            400,
          );
        }
        if (file.size > MAX_PHOTO_SIZE_BYTES) {
          return json(
            {
              success: false,
              error: "File size exceeds maximum permitted limit of 10MB.",
              code: "FILE_TOO_LARGE",
            },
            400,
          );
        }
        const bytes = new Uint8Array(await file.arrayBuffer());
        const validationError = validatePhotoUpload({ bytes, contentType: file.type });
        if (validationError) {
          return json(
            { success: false, error: validationError, code: "FILE_VALIDATION_FAILED" },
            400,
          );
        }

        const admin = await getAdmin();
        const { data: activity } = await admin
          .from("activities")
          .select("id")
          .eq("id", activityId)
          .maybeSingle();
        if (!activity) {
          return json(
            { success: false, error: "Target activity record not found.", code: "NOT_FOUND" },
            404,
          );
        }

        // Server-generated object key; client filename is never used.
        const photoId = crypto.randomUUID();
        const objectKey = `activities/${activityId}/${photoId}.${EXT_BY_MIME[file.type]}`;

        const { error: uploadError } = await admin.storage
          .from(bucket)
          .upload(objectKey, bytes, { contentType: file.type, upsert: false });
        if (uploadError) {
          return json(
            {
              success: false,
              error:
                "Photo storage upload failed. Check the configured bucket exists and is writable by the service role.",
              code: "STORAGE_UPLOAD_FAILED",
            },
            502,
          );
        }

        // DB row only after successful upload; clean up the object on failure.
        const db = admin as unknown as {
          from: (table: string) => {
            insert: (
              row: Record<string, unknown>,
            ) => Promise<{ error: { message: string } | null }>;
          };
        };
        const { error: dbError } = await db.from("activity_photos").insert({
          id: photoId,
          activity_id: activityId,
          photo_url: objectKey,
          caption: caption || "Activity evidence photo",
          uploaded_by: uploaderId,
          uploaded_by_enrollment_id: officerGate.ok ? null : uploaderId,
          status: "verified",
          storage_bucket: bucket,
          object_key: objectKey,
          content_type: file.type,
          size_bytes: bytes.length,
        });
        if (dbError) {
          await admin.storage
            .from(bucket)
            .remove([objectKey])
            .catch(() => undefined);
          return json(
            {
              success: false,
              error: "Failed to record uploaded photo; the stored object was removed.",
              code: "PHOTO_RECORD_FAILED",
            },
            500,
          );
        }

        const { logAuditEvent } = await import("@backend/lib/audit-log.server");
        const audit = await logAuditEvent({
          actor: uploaderId,
          actorRole,
          action: "photo_upload",
          target: `activity_photo:${photoId}`,
          ip: extractClientIp(request),
          metadata: { activityId, contentType: file.type, sizeBytes: bytes.length },
        });
        if (!audit.ok) console.error("[photos] audit write failed:", audit.error);

        return json(
          {
            success: true,
            data: {
              photo_id: photoId,
              activity_id: activityId,
              status: "verified",
              content_type: file.type,
              size_bytes: bytes.length,
            },
          },
          201,
        );
      },
    },
  },
});
