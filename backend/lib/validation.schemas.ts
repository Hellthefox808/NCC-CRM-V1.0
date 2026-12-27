/**
 * Zod validation schemas for NCC portal authentication and data validation
 *
 * These schemas ensure type safety and input validation across all API endpoints,
 * preventing injection attacks and ensuring data integrity.
 */

import { z } from "zod";
import { extractClientIpFromHeaders } from "./auth-session.server.ts";

// ── Common validation patterns ──────────────────────────────────────

/** Validates an ISO calendar date (`YYYY-MM-DD`) via UTC round-trip. */
export function isValidIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

/** Validates Indian mobile numbers (10 digits, starting with 6-9) */
const indianMobileSchema = z
  .string()
  .regex(/^[6-9]\d{9}$/, "Invalid mobile number format")
  .transform((val) => val.replace(/\s+/g, ""));

/** Validates email addresses with enhanced security */
const emailSchema = z
  .string()
  .email("Invalid email address")
  .min(5, "Email too short")
  .max(100, "Email too long")
  .toLowerCase()
  .refine((email) => !email.includes(".."), "Invalid email format")
  .refine((email) => !/[<>'"&]/.test(email), "Email contains invalid characters");

/** Enhanced password validation with security requirements */
const strongPasswordSchema = z
  .string()
  .min(8, "Password must be at least 8 characters long")
  .max(128, "Password too long")
  .regex(/[a-z]/, "Password must contain at least one lowercase letter")
  .regex(/[A-Z]/, "Password must contain at least one uppercase letter")
  .regex(/\d/, "Password must contain at least one number")
  .regex(/[!@#$%^&*(),.?":{}|<>]/, "Password must contain at least one special character")
  .refine((pwd) => !/(.)\1{2,}/.test(pwd), "Password cannot have repeated characters")
  .refine((pwd) => !/^(password|123456|qwerty)/i.test(pwd), "Password is too common");

/** Legacy password schema for backward compatibility during transition */
const legacyPasswordSchema = z
  .string()
  .min(6, "Password must be at least 6 characters")
  .max(128, "Password too long");

/** SBU Roll Number validation */
const sbuRollSchema = z
  .string()
  .regex(/^SBU\d{7}$/i, "Invalid SBU Roll Number format (e.g., SBU2401211)")
  .transform((val) => val.toUpperCase());

/** NCC Enrollment ID validation */
const enrollmentIdSchema = z
  .string()
  .regex(/^[A-Z]{2}\d{2}[A-Z]{2}\d{4,6}$/i, "Invalid NCC Enrollment ID format")
  .transform((val) => val.toUpperCase());

/** Username validation (alphanumeric + underscore/dot) */
const usernameSchema = z
  .string()
  .min(3, "Username too short")
  .max(50, "Username too long")
  .regex(/^[a-zA-Z0-9_.]+$/, "Username can only contain letters, numbers, dots, and underscores")
  .toLowerCase();

/** OTP code validation (6 digits) */
const otpCodeSchema = z
  .string()
  .regex(/^\d{6}$/, "OTP must be exactly 6 digits")
  .transform((val) => val.trim());

/** IP address validation for audit logging */
const ipAddressSchema = z.union([
  z.ipv4("Invalid IP address"),
  z.ipv6("Invalid IP address"),
  z.literal("unknown"),
]);

// ── Authentication Schemas ──────────────────────────────────────────

const baseLoginObject = z.object({
  // Portal hint ONLY. The authorization role is resolved server-side from
  // app_credentials.role / officer / cadet records; a mismatched hint is
  // rejected, it can never grant a role (P0 / C1).
  userType: z
    .enum(["cadet", "admin"], {
      error: "User type must be 'cadet' or 'admin'",
    })
    .optional(),
  username: z.string().optional(),
  email: emailSchema.optional(),
  password: z
    .string()
    .min(8, "Password must be at least 8 characters")
    .max(128, "Password too long"),
});

const validateLoginIdentifiers = (
  data: { userType?: "cadet" | "admin"; username?: string; email?: string },
  ctx: z.RefinementCtx,
) => {
  // At least one identifier required
  if (!data.username && !data.email) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Either username or email is required",
      path: ["username"],
    });
  }

  // Validate identifier format based on userType — accept any reasonable non-empty string;
  // the server resolves the identifier against the cadets table. A strict regex here
  // would false-reject valid NCC enrollment IDs with varying wing/battalion codes.
  if (data.userType === "cadet" && data.username) {
    const identifier = data.username.trim();
    // Block obviously malformed values (empty after trim, or containing injection chars)
    if (!identifier || /[<>'";&|`]/.test(identifier)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Identifier contains invalid characters",
        path: ["username"],
      });
    }
  }
};

/** Login request validation */
export const loginRequestSchema = baseLoginObject.superRefine(validateLoginIdentifiers);

/** Enhanced login request with strong password (for new registrations) */
export const enhancedLoginRequestSchema = baseLoginObject
  .extend({
    password: strongPasswordSchema,
  })
  .superRefine(validateLoginIdentifiers);

/** OTP purpose definition */
export const otpPurposeSchema = z
  .enum(["password_reset", "onboarding", "account_activation", "verification"])
  .default("password_reset");

/** OTP request validation */
export const otpRequestSchema = z.object({
  identifier: z
    .string()
    .min(1, "Identifier is required")
    .max(100, "Identifier too long")
    .transform((val) => val.trim().toLowerCase()),
  // Portal hint only; never used for authorization.
  userType: z.enum(["cadet", "admin"]).optional(),
  purpose: otpPurposeSchema,
});

/** OTP verification validation */
export const otpVerifySchema = z
  .object({
    identifier: z
      .string()
      .min(1, "Identifier is required")
      .transform((val) => val.trim().toLowerCase()),
    code: otpCodeSchema,
    newPassword: strongPasswordSchema.optional(),
    purpose: otpPurposeSchema,
  })
  .superRefine((data, ctx) => {
    // If setting new password, it's required and must be strong
    if (data.newPassword !== undefined && data.newPassword.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "New password cannot be empty when provided",
        path: ["newPassword"],
      });
    }
  });

/** Onboarding batch step update validation */
export const onboardingBatchSchema = z.object({
  steps: z.partialRecord(
    z.enum([
      "profile_completed",
      "contact_verified",
      "documents_verified",
      "declaration_accepted",
      "orientation_completed",
    ]),
    z.boolean(),
  ),
});

// ── Cadet Registration Schemas ──────────────────────────────────────

/** Cadet enrollment form validation */
export const cadetEnrollmentSchema = z
  .object({
    // Personal Information
    fullName: z
      .string()
      .min(2, "Full name too short")
      .max(100, "Full name too long")
      .regex(/^[a-zA-Z\s.]+$/, "Name can only contain letters, spaces, and dots"),

    gender: z.enum(["SD", "SW", "Male", "Female", "Other"]),

    dob: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, "Date must be in YYYY-MM-DD format")
      .refine((date) => {
        const birthDate = new Date(date);
        const today = new Date();
        const age = today.getFullYear() - birthDate.getFullYear();
        return age >= 15 && age <= 28;
      }, "Age must be between 15-28 years"),

    mobile: z
      .string()
      .transform((val) => {
        const cleaned = val.replace(/\D/g, "");
        return cleaned.length > 10 ? cleaned.slice(-10) : cleaned;
      })
      .refine((val) => /^[6-9]\d{9}$/.test(val), "Invalid 10-digit Indian mobile number"),
    email: emailSchema,

    fatherName: z.string().optional(),
    motherName: z.string().optional(),
    bloodGroup: z.string().optional(),
    identificationMark: z.string().optional(),

    // Academic Information
    sbuRollNo: z.string().min(1, "SBU Roll Number is required").max(50, "Roll number too long"),
    sbuCourse: z.string().min(1, "Course is required").max(100, "Course name too long").optional(),
    course: z.string().max(100).optional(),
    sbuDepartment: z.string().max(100).optional(),
    branch: z.string().max(100).optional(),
    sbuYear: z.string().optional(),
    sbuSemester: z.union([z.string(), z.number()]).optional(),
    semester: z.number().min(1).max(8).optional(),
    marksPercentage10th: z.union([z.number(), z.string()]).optional(),
    marksPercentage12th: z.union([z.number(), z.string()]).optional(),

    // Physical & Sports Details
    heightCm: z.union([z.number(), z.string()]).optional(),
    weightKg: z.union([z.number(), z.string()]).optional(),
    run1600mTime: z.string().optional(),
    pushupsCount: z.union([z.number(), z.string()]).optional(),
    hasJuniorCertificate: z.boolean().optional(),
    juniorCertificateNo: z.string().optional().nullable(),
    sportsLevel: z.string().optional(),
    sportsDetails: z.string().optional().nullable(),

    // Bank & Residence
    bankName: z.string().optional(),
    accountNumber: z.string().optional(),
    ifscCode: z.string().optional(),
    presentAddress: z.string().optional(),
    permanentAddress: z.string().optional(),
    pinCode: z.string().optional(),
    guardianName: z.string().optional(),
    guardianRelation: z.string().optional(),
    guardianMobile: z.string().optional(),
    declarationAccepted: z.boolean().optional(),
    parentConsentAccepted: z.boolean().optional(),

    // Identity Information
    aadhaarNumber: z
      .string()
      .transform((val) => val.replace(/\D/g, ""))
      .refine((val) => /^\d{12}$/.test(val), "Aadhaar number must be exactly 12 digits"),

    // Optional application tracking number
    applicationNo: z.string().optional(),
    applicationId: z.string().optional(),

    // Optional password for new accounts
    password: strongPasswordSchema.optional(),
    confirmPassword: z.string().optional(),
  })
  .superRefine((data, ctx) => {
    if (data.password && data.password !== data.confirmPassword) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Passwords do not match",
        path: ["confirmPassword"],
      });
    }
  });

// ── Session & Security Schemas ──────────────────────────────────────

/** Session token validation */
export const sessionTokenSchema = z
  .string()
  .regex(/^sess_[a-f0-9]{64}$/, "Invalid session token format");

/** Audit log event validation */
export const auditEventSchema = z.object({
  actor: z.string().min(1, "Actor is required").max(100, "Actor too long"),
  action: z.enum([
    "login_success",
    "login_failure",
    "logout",
    "session_expired",
    "password_reset",
    "otp_issued",
    "otp_verified",
    "otp_failed",
    "enrollment_submit",
    "enrollment_status_change",
    "cadet_modified",
    "notification_broadcast",
    "roster_sync",
    "export_data",
  ]),
  target: z.string().min(1, "Target is required").max(100, "Target too long"),
  ip: ipAddressSchema.optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

// ── File Upload Schemas ─────────────────────────────────────────────

/** File upload validation */
export const fileUploadSchema = z.object({
  activity_id: z.string().uuid("Invalid activity ID"),
  file_name: z
    .string()
    .min(1, "Filename is required")
    .max(255, "Filename too long")
    .regex(/^[^<>:"/\\|?*]+\.(jpg|jpeg|png|webp)$/i, "Invalid filename or extension"),
  content_type: z.enum(["image/jpeg", "image/png", "image/webp"], {
    error: "Only JPEG, PNG, and WebP images are allowed",
  }),
  file_size_bytes: z
    .number()
    .min(1, "File cannot be empty")
    .max(10 * 1024 * 1024, "File size exceeds 10MB limit")
    .optional(),
  latitude: z.number().min(-90).max(90).optional(),
  longitude: z.number().min(-180).max(180).optional(),
});

// ── API Response Schemas ────────────────────────────────────────────

/** Standard API response validation */
export const apiResponseSchema = <T>(dataSchema: z.ZodSchema<T>) =>
  z.object({
    success: z.boolean(),
    message: z.string().optional(),
    error: z.string().optional(),
    code: z.string().optional(),
    data: dataSchema.optional(),
  });

// ── Validation Helpers ──────────────────────────────────────────────

/** Validates and sanitizes request body with detailed error reporting */
export function validateRequestBody<T>(
  schema: z.ZodSchema<T>,
  body: unknown,
  context = "request",
): { success: true; data: T } | { success: false; error: string; issues: z.ZodIssue[] } {
  try {
    const result = schema.safeParse(body);

    if (result.success) {
      return { success: true, data: result.data };
    }

    const issues = result.error.issues;
    const primaryError = issues[0];
    const errorMessage = primaryError.message || `Invalid ${context} format`;

    return {
      success: false,
      error: errorMessage,
      issues: issues,
    };
  } catch (err) {
    return {
      success: false,
      error: "Validation failed.",
      issues: [],
    };
  }
}

/** Sanitizes string input to prevent XSS */
export function sanitizeString(input: string): string {
  return input
    .replace(/[<>'"&]/g, "") // Remove potential XSS characters
    .trim()
    .slice(0, 1000); // Limit length
}

/**
 * Client IP for rate limiting/audit. Proxy headers are honoured only when
 * TRUST_PROXY is configured (see auth-session.server.ts for values);
 * otherwise every request buckets as "unknown" rather than trusting
 * attacker-controlled headers.
 */
export function extractClientIp(request: Request): string {
  return extractClientIpFromHeaders(request.headers);
}

// ── Mutating-route schemas (P0 hardening) ───────────────────────────

const boundedString = (max: number) => z.string().max(max);

/** Empty / fieldless JSON body (e.g. mark-read, publish, cancel). */
export const emptyBodySchema = z.object({}).passthrough();

/** Public enrollment status lookup: application number + date of birth. */
export const statusLookupSchema = z.object({
  applicationNumber: z.string().trim().min(4).max(64),
  dateOfBirth: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Date of birth must be YYYY-MM-DD"),
});

export const aiChatSchema = z.object({
  message: z.string().trim().min(1).max(1000),
  // History entries are re-sanitized server-side (user/assistant only);
  // the schema only bounds shape/size here.
  history: z
    .array(
      z.object({
        role: z.string().max(20),
        content: z.string().max(4000),
      }),
    )
    .max(20)
    .optional(),
  lowLatency: z.boolean().optional(),
  thinkingMode: z.boolean().optional(),
});

export const notificationCreateSchema = z.object({
  title: z.string().trim().min(1).max(200),
  body: z.string().trim().min(1).max(2000),
  category: boundedString(50).optional(),
  priority: z.enum(["LOW", "NORMAL", "HIGH", "URGENT"]).optional(),
  actionType: boundedString(50).optional(),
  actionLabel: boundedString(50).optional(),
});

export const forgotPasswordSchema = z.object({
  identifier: z.string().trim().min(1).max(100),
});

export const activateTokenSchema = z.object({
  token: z.string().trim().min(16).max(512),
});

export const setPasswordSchema = z.object({
  token: z.string().trim().min(16).max(512),
  password: strongPasswordSchema,
});

/** Chat/message mutation bodies: known fields bounded, extras tolerated. */
export const messageBodySchema = z
  .object({
    content: boundedString(4000).optional(),
    conversationId: boundedString(128).optional(),
    replyToId: boundedString(128).optional(),
    messageId: boundedString(128).optional(),
    userId: boundedString(128).optional(),
    name: boundedString(200).optional(),
    role: boundedString(50).optional(),
    memberRole: boundedString(50).optional(),
    emoji: boundedString(32).optional(),
    optionId: boundedString(128).optional(),
    question: boundedString(500).optional(),
    options: z.array(boundedString(200)).max(10).optional(),
    allowsMultiple: z.boolean().optional(),
    isPinned: z.boolean().optional(),
    title: boundedString(300).optional(),
    assignedTo: boundedString(128).optional(),
    dueDate: boundedString(64).optional(),
    priority: boundedString(20).optional(),
    type: boundedString(50).optional(),
    recipientId: boundedString(128).optional(),
    recipientName: boundedString(200).optional(),
    attachments: z.array(z.record(z.string(), z.unknown())).max(10).optional(),
  })
  .passthrough();

export const calendarEventSchema = z
  .object({
    title: z.string().trim().min(1).max(300),
    startTime: boundedString(64),
    endTime: boundedString(64),
    eventType: boundedString(100).optional(),
    timezone: boundedString(64).optional(),
    location: boundedString(300).optional(),
    description: boundedString(5000).optional(),
    isAllDay: z.boolean().optional(),
    status: z.enum(["DRAFT", "PUBLISHED", "CANCELLED"]).optional(),
  })
  .passthrough();

export const activityCreateSchema = z
  .object({
    title: z.string().trim().min(1).max(300),
    startTime: boundedString(64),
    category: boundedString(100).optional(),
    description: boundedString(5000).optional(),
    imageUrl: boundedString(2048).optional(),
    location: boundedString(300).optional(),
    endTime: boundedString(64).nullable().optional(),
    status: boundedString(50).optional(),
    organizer: boundedString(200).optional(),
  })
  .passthrough();

export const anoDecisionSchema = z
  .object({
    reason: boundedString(2000).optional(),
    remarks: boundedString(2000).optional(),
  })
  .passthrough();

/** Fallback bound for mutating routes without a dedicated schema. */
export const boundedJsonObjectSchema = z
  .record(z.string(), z.unknown())
  .refine((obj) => Object.keys(obj).length <= 100, "Too many fields");

// ── Export all schemas for use across the application ───────────────

export {
  indianMobileSchema,
  emailSchema,
  strongPasswordSchema,
  legacyPasswordSchema,
  sbuRollSchema,
  enrollmentIdSchema,
  usernameSchema,
  otpCodeSchema,
};
