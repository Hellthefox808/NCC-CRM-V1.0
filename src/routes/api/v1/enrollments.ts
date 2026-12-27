import { createFileRoute } from "@tanstack/react-router";
import { buildEnrollmentRow, getAdmin, json, mapToCadetRecord } from "@backend/lib/ncc-db";
import {
  escapeIlikePattern,
  parsePagination,
  postgrestOrClause,
} from "@backend/lib/auth-session.server";

export const Route = createFileRoute("/api/v1/enrollments")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const { requireOfficer } = await import("@backend/lib/cadet-registry.server");
        const gate = await requireOfficer(request);
        if (!gate.ok) return json({ success: false, error: gate.error }, gate.status);

        const url = new URL(request.url);
        const status = url.searchParams.get("status");
        const gender = url.searchParams.get("gender");
        const sbuCourse = url.searchParams.get("sbuCourse");
        const search = url.searchParams.get("search");
        const sortBy = url.searchParams.get("sortBy");
        const order = url.searchParams.get("order");
        const { page, limit } = parsePagination(url.searchParams, 50, 100);

        const SORT_COLUMNS: Record<string, string> = {
          fullName: "full_name",
          applicationDate: "application_date",
          status: "status",
          selectionRank: "selection_rank",
          heightCm: "height_cm",
          marksPercentage12th: "marks_percentage_12th",
        };

        try {
          const admin = await getAdmin();
          let query = admin.from("cadet_enrollments").select("*", { count: "exact" });

          if (status) query = query.eq("status", status);
          if (gender) query = query.eq("gender", gender);
          if (sbuCourse) query = query.ilike("sbu_course", `%${escapeIlikePattern(sbuCourse)}%`);
          if (search && search.trim()) {
            const q = search.trim().slice(0, 100);
            query = query.or(
              ["full_name", "id", "enrollment_no", "mobile", "sbu_roll_no"]
                .map((column) => postgrestOrClause(column, "ilike", q, { contains: true }))
                .join(","),
            );
          }

          const sortColumn = (sortBy && SORT_COLUMNS[sortBy]) || "application_date";
          query = query.order(sortColumn, { ascending: order !== "desc" });
          query = query.range((page - 1) * limit, page * limit - 1);

          const { data, count, error } = await query;
          if (error) throw error;

          const mapped = (data ?? []).map(mapToCadetRecord);
          const total = count ?? mapped.length;

          const { auditRegisterAccess } = await import("@backend/lib/audit-log.server");
          const { extractClientIp } = await import("@backend/lib/validation.schemas");
          const audit = await auditRegisterAccess({
            actorId: gate.actorId || gate.officerName || "officer",
            actorRole: gate.role,
            kind: "read",
            target: "cadet_enrollments",
            ip: extractClientIp(request),
            recordCount: mapped.length,
          });
          if (!audit.ok) console.error("[enrollments] register-read audit failed:", audit.error);

          return json(
            {
              success: true,
              data: {
                enrollments: mapped,
                count: mapped.length,
                total,
                page,
                totalPages: Math.max(1, Math.ceil(total / limit)),
              },
              meta: { cacheHit: false, requestId: request.headers.get("x-request-id") },
            },
            200,
            { "X-Cache": "MISS" },
          );
        } catch {
          return json({ success: false, error: "Database error fetching enrollments" }, 500);
        }
      },

      POST: async ({ request }) => {
        const { cadetEnrollmentSchema, validateRequestBody, extractClientIp } =
          await import("@backend/lib/validation.schemas");

        // Rate limiting: Max 5 submissions per 15 minutes per IP
        const clientIp = extractClientIp(request);
        const { checkRateLimitAsync } = await import("@backend/lib/rate-limiter.server");
        const rateLimit = await checkRateLimitAsync(`enrollment_submit:${clientIp}`, {
          maxAttempts: 5,
          windowMs: 15 * 60 * 1000,
        });
        if (!rateLimit.allowed) {
          return json(
            {
              success: false,
              error: "Too many enrollment submissions from this network. Please try again later.",
              code: "RATE_LIMIT_EXCEEDED",
              retryAfter: Math.ceil(rateLimit.retryAfterMs / 1000),
            },
            429,
          );
        }

        const rawBody = await request.json().catch(() => ({}));
        const validation = validateRequestBody(
          cadetEnrollmentSchema,
          rawBody,
          "cadet enrollment application",
        );

        if (!validation.success) {
          return json(
            {
              success: false,
              error: validation.error,
              code: "VALIDATION_FAILED",
              details: validation.issues.map((issue) => ({
                field: issue.path.join("."),
                message: issue.message,
              })),
            },
            400,
          );
        }

        const data = validation.data;

        try {
          const admin = await getAdmin();
          const { data: inserted, error } = await admin
            .from("cadet_enrollments")
            .insert(buildEnrollmentRow(data))
            .select("*")
            .single();

          if (error) throw error;

          const mapped = mapToCadetRecord(inserted);

          // Multi-Tier Cache Invalidation
          const { invalidateCachePrefix } = await import("@backend/lib/cache.server");
          await invalidateCachePrefix("ncc:enrollment:");

          // Structured Security Audit Log
          const { recordAuditLog } = await import("@backend/lib/audit-log.server");
          await recordAuditLog({
            actorId: mapped.id,
            actor: "applicant",
            action: "enrollment_submit",
            target: mapped.id,
            ip: clientIp,
            details: "New cadet enrollment Form 1 submitted",
            metadata: { applicationId: mapped.id },
          });

          // Multi-Channel Dispatch: Email + WhatsApp + SMS with 18-digit Application Number
          const { sendMultiChannelApplicationConfirmation } =
            await import("@backend/services/messaging/multichannel.service");
          const dispatchResult = await sendMultiChannelApplicationConfirmation({
            applicationId: mapped.id,
            fullName: mapped.fullName,
            email: mapped.email,
            mobile: mapped.mobile,
            sbuCourse: mapped.sbuCourse,
            submissionDate: mapped.applicationDate || new Date().toISOString().split("T")[0],
          });

          // Minimal response: application number + status + honest dispatch
          // state only. No Aadhaar/bank/full record is echoed back.
          return json(
            {
              success: true,
              message: "NCC Enrollment Application submitted successfully.",
              data: {
                applicationNo: mapped.id,
                status: mapped.status,
                dispatches: {
                  email: dispatchResult.email.success ? "sent" : "failed",
                  whatsapp: dispatchResult.whatsapp.status.toLowerCase(),
                  sms: dispatchResult.sms.status.toLowerCase(),
                },
              },
            },
            201,
            { "Cache-Control": "private, no-store" },
          );
        } catch (err: unknown) {
          console.error("[enrollments] submission failed", err);
          return json({ success: false, error: "Failed to submit enrollment." }, 500);
        }
      },
    },
  },
});
