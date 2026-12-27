import { createFileRoute } from "@tanstack/react-router";
import { getAdmin, json } from "@backend/lib/ncc-db";
import { maskPersonName, postgrestOrClause } from "@backend/lib/auth-session.server";
import {
  extractClientIp,
  statusLookupSchema,
  validateRequestBody,
} from "@backend/lib/validation.schemas";

const NO_STORE = { "Cache-Control": "private, no-store" };

/**
 * Public application-status lookup (H4).
 *
 * Requires BOTH the application number AND the applicant's date of birth.
 * Aadhaar / mobile / roll-number-only lookups are not accepted. The
 * response is minimal (masked name + status) with no officer remarks,
 * and is never publicly cacheable.
 */
async function lookupStatus(request: Request, applicationNumber: string, dateOfBirth: string) {
  const validation = validateRequestBody(
    statusLookupSchema,
    { applicationNumber, dateOfBirth },
    "status lookup",
  );
  if (!validation.success) {
    return json(
      {
        success: false,
        error: "Application number and date of birth are both required.",
        code: "STATUS_LOOKUP_INPUT_REQUIRED",
      },
      400,
      NO_STORE,
    );
  }

  const clientIp = extractClientIp(request);
  const { checkRateLimitAsync } = await import("@backend/lib/rate-limiter.server");
  const ipLimit = await checkRateLimitAsync(`status_query_ip:${clientIp}`, {
    maxAttempts: 10,
    windowMs: 60 * 1000,
  });
  const appLimit = await checkRateLimitAsync(
    `status_query_app:${validation.data.applicationNumber.toLowerCase()}`,
    { maxAttempts: 10, windowMs: 60 * 1000 },
  );
  if (!ipLimit.allowed || !appLimit.allowed) {
    return json(
      {
        success: false,
        error: "Too many tracking lookups. Please wait a moment before trying again.",
        code: "RATE_LIMIT_EXCEEDED",
      },
      429,
      NO_STORE,
    );
  }

  try {
    const admin = await getAdmin();
    const appNo = validation.data.applicationNumber;
    const { data, error } = await admin
      .from("cadet_enrollments")
      .select("id, enrollment_no, full_name, status, application_date")
      .or(
        [
          postgrestOrClause("id", "ilike", appNo),
          postgrestOrClause("enrollment_no", "ilike", appNo),
        ].join(","),
      )
      .eq("dob", validation.data.dateOfBirth)
      .limit(1)
      .maybeSingle();

    if (error) throw error;
    if (!data) {
      // Same response for unknown number and wrong DOB (anti-enumeration).
      return json(
        {
          success: false,
          error: "No application found matching those details.",
          code: "RECORD_NOT_FOUND",
        },
        404,
        NO_STORE,
      );
    }

    return json(
      {
        success: true,
        data: {
          record: {
            applicationNumber: data.id,
            enrollmentNo: data.enrollment_no || undefined,
            fullName: maskPersonName(data.full_name),
            status: data.status,
            applicationDate: data.application_date,
          },
        },
      },
      200,
      NO_STORE,
    );
  } catch (err) {
    console.error("[enrollments/status] lookup failed", err);
    return json(
      { success: false, error: "Status lookup failed. Please try again." },
      500,
      NO_STORE,
    );
  }
}

export const Route = createFileRoute("/api/v1/enrollments/status/$query")({
  server: {
    handlers: {
      // Preferred: DOB in the POST body, not the URL.
      POST: async ({ request, params }) => {
        const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
        const applicationNumber =
          typeof body.applicationNumber === "string"
            ? body.applicationNumber
            : decodeURIComponent(params.query || "");
        const dateOfBirth = typeof body.dateOfBirth === "string" ? body.dateOfBirth : "";
        return lookupStatus(request, applicationNumber, dateOfBirth);
      },
      GET: async ({ request, params }) => {
        const url = new URL(request.url);
        return lookupStatus(
          request,
          decodeURIComponent(params.query || ""),
          url.searchParams.get("dateOfBirth") || "",
        );
      },
    },
  },
});
