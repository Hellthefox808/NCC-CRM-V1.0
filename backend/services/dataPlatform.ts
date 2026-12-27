import { CadetRecord } from "@/types";
import { NotificationItem } from "@frontend/features/NotificationsFeed";
import type {
  Conversation,
  ChatMessage,
  ConversationMember,
  ChatContact,
  CrmCardPayload,
  AttachmentItem,
  PollData,
  MemberRole,
} from "@backend/services/messaging/chat.service";

// Enterprise Data Platform Types & Schema Definitions
export interface ApiResponse<T> {
  success: boolean;
  data?: T;
  message?: string;
  error?: string;
  code?: string;
  requestId?: string;
  timestamp?: string;
  meta?: {
    page?: number;
    limit?: number;
    total?: number;
    totalPages?: number;
    cacheHit?: boolean;
    latencyMs?: number;
  };
}

export interface EnrollmentFilters {
  status?: string;
  gender?: string;
  sbuCourse?: string;
  search?: string;
  sortBy?: string;
  order?: "asc" | "desc";
  page?: number;
  limit?: number;
}

export interface SystemMetrics {
  uptimeSeconds: number;
  activeEnrollmentsCount: number;
  totalApplications: number;
  enrolledCount: number;
  pendingCount: number;
  sdCount: number;
  swCount: number;
  activeEventsCount: number;
  notificationsCount: number;
  activeSessionsCount: number;
  memoryUsageMb: number;
  heapTotalMb: number;
  rssMb: number;
  cache: unknown;
}

// Typed Custom Error
export class DataPlatformError extends Error {
  code: string;
  status: number;
  requestId?: string;

  constructor(message: string, code = "UNKNOWN_ERROR", status = 500, requestId?: string) {
    super(message);
    this.name = "DataPlatformError";
    this.code = code;
    this.status = status;
    this.requestId = requestId;
  }
}

// Client-Side In-Memory Cache Store with TTL & Request Deduplication
class QueryCache {
  private cache = new Map<string, { data: unknown; expiry: number }>();
  private inFlight = new Map<string, Promise<unknown>>();

  set(key: string, data: unknown, ttlMs = 15000) {
    this.cache.set(key, { data, expiry: Date.now() + ttlMs });
  }

  get<T = unknown>(key: string): T | null {
    const item = this.cache.get(key);
    if (!item) return null;
    if (Date.now() > item.expiry) {
      this.cache.delete(key);
      return null;
    }
    return item.data as T;
  }

  invalidatePattern(pattern: string) {
    for (const key of this.cache.keys()) {
      if (key.includes(pattern)) {
        this.cache.delete(key);
      }
    }
  }

  clear() {
    this.cache.clear();
    this.inFlight.clear();
  }

  async deduplicate<T>(key: string, fetcher: () => Promise<T>): Promise<T> {
    if (this.inFlight.has(key)) {
      return this.inFlight.get(key) as Promise<T>;
    }
    const promise = fetcher().finally(() => {
      this.inFlight.delete(key);
    });
    this.inFlight.set(key, promise);
    return promise;
  }
}

export const dataCache = new QueryCache();

// Centralized Enterprise Data Platform API SDK
export class EnterpriseDataPlatform {
  private static BASE_URL = "/api/v1";
  // Cookie-only session: the HttpOnly `ncc_session` cookie is sent via
  // `credentials: "same-origin"`. No token is stored in JS-accessible
  // storage or sent as a bearer header.

  public static clearCache(): void {
    dataCache.clear();
  }

  public static invalidateCache(pattern: string): void {
    dataCache.invalidatePattern(pattern);
  }

  /**
   * Helper request handler with validation, correlation ID, retries, and errors
   */
  private static async request<T>(
    endpoint: string,
    options: RequestInit & { idempotencyKey?: string } = {},
    retries = 2,
    backoffMs = 300,
  ): Promise<ApiResponse<T>> {
    const method = (options.method || "GET").toUpperCase();
    // Non-idempotent requests are never auto-retried (a retry could
    // double-submit an enrollment/message). Callers may pass an
    // Idempotency-Key for servers that honour it; retry stays off.
    const effectiveRetries = method === "GET" || method === "HEAD" ? retries : 0;
    const { idempotencyKey, ...fetchOptions } = options;
    const requestId = `req_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "X-Request-ID": requestId,
      "X-Client-Version": "v3000",
      ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
      ...((options.headers as Record<string, string>) || {}),
    };

    let lastError: unknown;

    for (let attempt = 0; attempt <= effectiveRetries; attempt++) {
      try {
        const signal =
          fetchOptions.signal ||
          (typeof AbortSignal !== "undefined" && "timeout" in AbortSignal
            ? AbortSignal.timeout(15_000)
            : undefined);
        const response = await fetch(`${this.BASE_URL}${endpoint}`, {
          ...fetchOptions,
          signal,
          credentials: "same-origin",
          headers,
        });

        if (response.status === 204) {
          return {
            success: true,
            requestId,
          } as ApiResponse<T>;
        }

        const contentType = response.headers.get("content-type") || "";
        const isJson = contentType.includes("application/json");
        const parsed = isJson
          ? ((await response.json().catch(() => null)) as Record<string, unknown> | null)
          : null;

        if (!response.ok) {
          throw new DataPlatformError(
            (parsed?.error as string) ||
              (parsed?.message as string) ||
              `Request failed with status ${response.status}`,
            (parsed?.code as string) || `HTTP_${response.status}`,
            response.status,
            (parsed?.requestId as string) || requestId,
          );
        }

        if (!isJson || !parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          throw new DataPlatformError(
            "Received an unexpected non-JSON response from the server.",
            "INVALID_JSON_RESPONSE",
            response.status,
            requestId,
          );
        }

        return parsed as unknown as ApiResponse<T>;
      } catch (err: unknown) {
        lastError = err;
        // Don't retry client 4xx errors or invalid non-JSON payloads
        if (
          err instanceof DataPlatformError &&
          ((err.status >= 400 && err.status < 500) || err.code === "INVALID_JSON_RESPONSE")
        ) {
          throw err;
        }
        if (attempt < effectiveRetries) {
          const jitterMs = Math.floor(Math.random() * 50);
          await new Promise((r) => setTimeout(r, backoffMs * Math.pow(2, attempt) + jitterMs));
        }
      }
    }

    throw (
      lastError || new DataPlatformError("Network request timeout", "NETWORK_ERROR", 504, requestId)
    );
  }

  /**
   * Secure User Authentication Login
   */
  static async login(payload: {
    userType: "cadet" | "admin";
    username?: string;
    email?: string;
    password?: string;
  }): Promise<
    ApiResponse<{
      userType: "cadet" | "admin";
      user: UserSessionProfile;
      expiresAt: string;
    }>
  > {
    const res = await this.request<{
      userType: "cadet" | "admin";
      user: UserSessionProfile;
      expiresAt: string;
    }>("/auth/login", {
      method: "POST",
      body: JSON.stringify(payload),
    });

    // Cookie-only session: the server sets the HttpOnly cookie and returns
    // no token in the body, so there is nothing to store client-side.
    // Clear any cached data from a previous account/session.
    dataCache.clear();
    return res;
  }

  /**
   * Requests a one-time verification code for the forgot-password flow.
   */
  static async requestPasswordOtp(payload: {
    identifier: string;
    userType: "cadet" | "admin";
  }): Promise<
    ApiResponse<{
      issued: boolean;
      destination: string;
      expiresAt: string | null;
      ttlMinutes: number;
      delivery: string;
      code: string | null;
    }>
  > {
    return this.request("/auth/otp/request", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  }

  /**
   * Verifies a one-time code and optionally sets a new portal password.
   */
  static async verifyPasswordOtp(payload: {
    identifier: string;
    code: string;
    newPassword?: string;
  }): Promise<ApiResponse<{ verified: boolean; passwordUpdated: boolean }>> {
    return this.request("/auth/otp/verify", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  }

  /**
   * Secure User Authentication Logout
   */
  static async logout(): Promise<ApiResponse<{ message: string }>> {
    try {
      const res = await this.request<{ message: string }>("/auth/logout", {
        method: "POST",
        body: JSON.stringify({}),
      });
      dataCache.clear();
      return res;
    } catch {
      dataCache.clear();
      return { success: true, message: "Logged out locally." };
    }
  }

  /**
   * Submit New Cadet Enrollment
   */
  static async submitEnrollment(enrollmentData: Partial<CadetRecord>): Promise<
    ApiResponse<{
      applicationNo: string;
      status: string;
      dispatches: { email: string; whatsapp: string; sms: string };
    }>
  > {
    dataCache.invalidatePattern("enrollments");
    return this.request<{
      applicationNo: string;
      status: string;
      dispatches: { email: string; whatsapp: string; sms: string };
    }>("/enrollments", {
      method: "POST",
      body: JSON.stringify(enrollmentData),
      idempotencyKey:
        typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : undefined,
    });
  }

  /**
   * Track Cadet Application Status
   */
  static async trackStatus(
    applicationNumber: string,
    dateOfBirth: string,
  ): Promise<
    ApiResponse<{
      record: {
        applicationNumber: string;
        enrollmentNo?: string;
        fullName: string;
        status: string;
        applicationDate: string;
      };
    }>
  > {
    // Both factors required server-side; DOB travels in the POST body and
    // the result is not cached client-side.
    return this.request<{
      record: {
        applicationNumber: string;
        enrollmentNo?: string;
        fullName: string;
        status: string;
        applicationDate: string;
      };
    }>(`/enrollments/status/${encodeURIComponent(applicationNumber.trim())}`, {
      method: "POST",
      body: JSON.stringify({ applicationNumber: applicationNumber.trim(), dateOfBirth }),
    });
  }

  /**
   * Get All Enrollments (Officer / Admin)
   */
  static async getEnrollments(
    filters: EnrollmentFilters = {},
  ): Promise<ApiResponse<{ enrollments: CadetRecord[]; count: number }>> {
    const params = new URLSearchParams();
    if (filters.status) params.set("status", filters.status);
    if (filters.gender) params.set("gender", filters.gender);
    if (filters.sbuCourse) params.set("sbuCourse", filters.sbuCourse);
    if (filters.search) params.set("search", filters.search);
    if (filters.sortBy) params.set("sortBy", filters.sortBy);
    if (filters.order) params.set("order", filters.order);
    if (filters.page) params.set("page", String(filters.page));
    if (filters.limit) params.set("limit", String(filters.limit));

    const queryString = params.toString() ? `?${params.toString()}` : "";
    const cacheKey = `enrollments:${queryString}`;
    const cached = dataCache.get<{ enrollments: CadetRecord[]; count: number }>(cacheKey);
    if (cached) return { success: true, data: cached, meta: { cacheHit: true } };

    const res = await dataCache.deduplicate(cacheKey, () =>
      this.request<{ enrollments: CadetRecord[]; count: number }>(`/enrollments${queryString}`),
    );

    if (res.success && res.data) {
      dataCache.set(cacheKey, res.data, 10000);
    }
    return res;
  }

  /**
   * Update Cadet Status & Officer Remarks
   */
  static async updateStatus(payload: {
    id: string;
    status: string;
    remarks?: string;
    enrollmentNo?: string;
  }): Promise<ApiResponse<{ updated: CadetRecord }>> {
    dataCache.invalidatePattern("enrollments");
    dataCache.invalidatePattern("status");
    return this.request<{ updated: CadetRecord }>("/enrollments/status", {
      method: "PATCH",
      body: JSON.stringify(payload),
    });
  }

  /**
   * Fetch All Cadet Notifications Feed
   */
  static async getNotifications(): Promise<
    ApiResponse<{ notifications: NotificationItem[]; unreadCount: number }>
  > {
    const cacheKey = "notifications_feed";
    const cached = dataCache.get<{ notifications: NotificationItem[]; unreadCount: number }>(
      cacheKey,
    );
    if (cached) return { success: true, data: cached, meta: { cacheHit: true } };

    const res = await dataCache.deduplicate(cacheKey, () =>
      this.request<{ notifications: NotificationItem[]; unreadCount: number }>("/notifications"),
    );

    if (res.success && res.data) {
      dataCache.set(cacheKey, res.data, 10000);
    }
    return res;
  }

  /**
   * Broadcast Official Officer Notice / Alert
   */
  static async broadcastNotice(
    notice: Partial<NotificationItem>,
  ): Promise<ApiResponse<{ notification: NotificationItem }>> {
    dataCache.invalidatePattern("notifications_feed");
    return this.request<{ notification: NotificationItem }>("/notifications", {
      method: "POST",
      body: JSON.stringify(notice),
    });
  }

  /**
   * Send Query to Gemini AI Cadre Guide
   */
  static async sendAiMessage(
    message: string,
    history?: Array<{ role: "user" | "assistant"; content: string }>,
    isLowLatency = false,
    thinkingMode = true,
  ): Promise<ApiResponse<{ reply: string }>> {
    return this.request<{ reply: string }>("/ai-chat", {
      method: "POST",
      body: JSON.stringify({ message, history, lowLatency: isLowLatency, thinkingMode }),
    });
  }

  /**
   * Fetch Platform Health Status
   */
  static async getHealth(): Promise<ApiResponse<{ status: string; timestamp: string }>> {
    return this.request<{ status: string; timestamp: string }>("/health");
  }

  /**
   * Fetch System Observability Metrics
   */
  static async getMetrics(): Promise<ApiResponse<SystemMetrics>> {
    return this.request<SystemMetrics>("/metrics");
  }

  /**
   * Officer-only: query the unit cadet register (Batch-I / Batch-II nominal rolls)
   */
  static async getCadets(
    filters: {
      search?: string;
      batch?: string;
      wing?: string;
      course?: string;
      page?: number;
      limit?: number;
    } = {},
  ): Promise<
    ApiResponse<{
      cadets: CadetRegisterRecord[];
      count: number;
      total: number;
      page: number;
      totalPages: number;
    }>
  > {
    const params = new URLSearchParams();
    Object.entries(filters).forEach(([key, value]) => {
      if (value !== undefined && value !== null && value !== "") params.set(key, String(value));
    });
    const qs = params.toString();
    return this.request(`/cadets${qs ? `?${qs}` : ""}`);
  }

  /**
   * Cadet-only: fetch the signed-in cadet's own register record
   */
  static async getMyCadetRecord(): Promise<ApiResponse<{ cadet: CadetRegisterRecord }>> {
    return this.request("/cadets/me");
  }

  /**
   * Officer-only: sync the shipped nominal roll into the cadet register
   */
  static async syncCadetRegister(): Promise<ApiResponse<{ synced: number; total: number }>> {
    return this.request("/cadets", { method: "POST" });
  }

  /**
   * Download Nominal Roll CSV File (historical endpoint name retained for compat)
   */
  static getExportExcelUrl(): string {
    return `${this.BASE_URL}/export-excel`;
  }

  /**
   * Fetch persisted parade attendance records & summary.
   */
  static async getAttendanceRecords(
    params: {
      cadetId?: string;
      date?: string;
      session?: string;
    } = {},
  ): Promise<
    ApiResponse<{
      records: Array<{
        id: string;
        cadetId: string;
        date: string;
        session: string;
        status: "present" | "absent" | "leave";
        remarks: string;
        markedBy: string;
      }>;
      count: number;
      summary: {
        total: number;
        present: number;
        absent: number;
        leave: number;
        percentage: number;
      };
    }>
  > {
    const qs = new URLSearchParams();
    if (params.cadetId) qs.set("cadetId", params.cadetId);
    if (params.date) qs.set("date", params.date);
    if (params.session) qs.set("session", params.session);
    const query = qs.toString();
    return this.request(`/attendance${query ? `?${query}` : ""}`);
  }

  /**
   * Officer-only: save parade attendance marks for a date + session.
   */
  static async markAttendance(payload: {
    date: string;
    session?: string;
    entries: Array<{ cadetId: string; status: "present" | "absent" | "leave"; remarks?: string }>;
  }): Promise<ApiResponse<{ records: unknown[]; count: number }>> {
    return this.request("/attendance", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  }

  /**
   * Build URL for filtered parade attendance CSV export.
   */
  static getAttendanceExportUrl(
    params: { cadetId?: string; date?: string; session?: string } = {},
  ): string {
    const qs = new URLSearchParams();
    if (params.cadetId) qs.set("cadetId", params.cadetId);
    if (params.date) qs.set("date", params.date);
    if (params.session) qs.set("session", params.session);
    const query = qs.toString();
    return `${this.BASE_URL}/attendance/export${query ? `?${query}` : ""}`;
  }

  /**
   * Fetch Unit Activities
   */
  static async getActivities(
    category?: string,
    status?: string,
  ): Promise<ApiResponse<{ activities: ActivityRecord[] }>> {
    const params = new URLSearchParams();
    if (category) params.set("category", category);
    if (status) params.set("status", status);
    const qs = params.toString();
    return this.request(`/activities${qs ? `?${qs}` : ""}`);
  }

  /**
   * Create New Activity (Officer-only)
   */
  static async createActivity(
    payload: Partial<ActivityRecord>,
  ): Promise<ApiResponse<{ activity: ActivityRecord }>> {
    return this.request("/activities", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  }

  /**
   * Fetch Calendar Events
   */
  static async getCalendarEvents(): Promise<ApiResponse<{ events: CalendarEventRecord[] }>> {
    return this.request("/calendar");
  }

  /**
   * Create Calendar Event (Officer-only)
   */
  static async createCalendarEvent(
    payload: Partial<CalendarEventRecord>,
  ): Promise<ApiResponse<{ event: CalendarEventRecord }>> {
    return this.request("/calendar", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  }

  /**
   * Fetch Annual Training Plans
   */
  static async getAnnualPlans(year?: number): Promise<ApiResponse<{ plans: AnnualPlanRecord[] }>> {
    return this.request(`/annual-plans?year=${year || 2026}`);
  }

  /**
   * Create Annual Plan Entry (Officer-only)
   */
  static async createAnnualPlan(
    payload: Partial<AnnualPlanRecord>,
  ): Promise<ApiResponse<{ plan: AnnualPlanRecord }>> {
    return this.request("/annual-plans", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  }

  /**
   * Fetch Staff Attendance for a Date (Officer-only)
   */
  static async getStaffAttendance(
    date?: string,
  ): Promise<ApiResponse<{ attendance: StaffAttendanceRecord[] }>> {
    const qs = date ? `?date=${encodeURIComponent(date)}` : "";
    return this.request(`/staff-attendance${qs}`);
  }

  /**
   * Clock-In / Clock-Out PI Staff (Officer-only)
   */
  static async clockStaff(payload: {
    staffName: string;
    staffRole?: string;
    action: "clock_in" | "clock_out";
    dutyLocation?: string;
    remarks?: string;
  }): Promise<ApiResponse<{ record: StaffAttendanceRecord }>> {
    return this.request("/staff-attendance", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  }

  /**
   * Fetch Security Audit Logs (Officer-only)
   */
  static async getAuditLogs(
    limit = 50,
    action?: string,
  ): Promise<ApiResponse<{ logs: AuditLogRecord[] }>> {
    const params = new URLSearchParams();
    params.set("limit", String(limit));
    if (action) params.set("action", action);
    return this.request(`/audit?${params.toString()}`);
  }

  /**
   * Fetch Cadet Leave Applications
   */
  static async getLeaves(
    cadetId?: string,
  ): Promise<ApiResponse<{ leaves: LeaveRecordItem[]; count: number }>> {
    const qs = cadetId ? `?cadetId=${encodeURIComponent(cadetId)}` : "";
    return this.request(`/leaves${qs}`);
  }

  /**
   * Submit New Cadet Leave Application
   */
  static async applyLeave(payload: {
    cadetId: string;
    cadetName?: string;
    category: string;
    startDate: string;
    endDate: string;
    reason: string;
  }): Promise<ApiResponse<{ leave: LeaveRecordItem }>> {
    return this.request("/leaves", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  }

  /**
   * Update Leave Application Status (Officer-only)
   */
  static async updateLeaveStatus(payload: {
    id: string;
    status: "Approved" | "Rejected";
    remarks?: string;
    officerName?: string;
  }): Promise<ApiResponse<{ leave: LeaveRecordItem }>> {
    return this.request("/leaves", {
      method: "PATCH",
      body: JSON.stringify(payload),
    });
  }

  /**
   * Fetch Cadet Discipline & Commendation Records
   */
  static async getDisciplineRecords(
    cadetId?: string,
  ): Promise<ApiResponse<{ records: DisciplineRecordItem[]; count: number }>> {
    const qs = cadetId ? `?cadetId=${encodeURIComponent(cadetId)}` : "";
    return this.request(`/discipline${qs}`);
  }

  /**
   * Add Discipline / Award Record (Officer-only)
   */
  static async addDisciplineRecord(payload: {
    cadetId: string;
    cadetName: string;
    type: "Appreciation" | "Reward" | "Warning" | "Punishment";
    title: string;
    date?: string;
    remarks: string;
    officerName?: string;
  }): Promise<ApiResponse<{ record: DisciplineRecordItem }>> {
    return this.request("/discipline", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  }

  /**
   * Request an OTP for authentication, activation, verification, or onboarding
   */
  static async requestOtp(payload: {
    identifier: string;
    purpose?: OtpPurpose;
  }): Promise<ApiResponse<{ message: string; cooldownSeconds: number; emailMasked?: string }>> {
    return this.request("/auth/otp/request", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  }

  /**
   * Verify an OTP code
   */
  static async verifyOtp(payload: {
    identifier: string;
    otp: string;
    purpose?: OtpPurpose;
  }): Promise<
    ApiResponse<{
      verified: boolean;
      message: string;
      purpose?: string;
      cadetLinked?: boolean;
    }>
  > {
    return this.request("/auth/otp/verify", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  }

  /**
   * Fetch Cadet Onboarding Checklist and Progress
   */
  static async getOnboardingProgress(
    cadetId?: string,
  ): Promise<ApiResponse<OnboardingProgressData>> {
    const qs = cadetId ? `?cadetId=${encodeURIComponent(cadetId)}` : "";
    return this.request(`/onboarding${qs}`);
  }

  /**
   * Update a specific onboarding step
   */
  static async updateOnboardingStep(
    step: string,
    payload: {
      completed?: boolean;
      cadetId?: string;
      metadata?: Record<string, unknown>;
    } = {},
  ): Promise<ApiResponse<OnboardingProgressData>> {
    return this.request(`/onboarding/${encodeURIComponent(step)}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    });
  }

  /**
   * Batch update multiple onboarding steps atomically
   */
  static async updateOnboardingBatch(payload: {
    cadetId?: string;
    steps: Record<string, boolean>;
    metadata?: Record<string, unknown>;
  }): Promise<ApiResponse<OnboardingProgressData>> {
    return this.request("/onboarding", {
      method: "PATCH",
      body: JSON.stringify(payload),
    });
  }

  // ── Communication Hub & Messaging API Methods ──────────────────────────────

  /**
   * List all conversations for current user
   */
  static async listConversations(): Promise<
    ApiResponse<{ conversations: Conversation[]; count: number }>
  > {
    return this.request("/messages/conversations", { method: "GET" });
  }

  /**
   * Create a direct conversation or group chat
   */
  static async createConversation(payload: {
    type: "direct" | "group" | "channel";
    title?: string;
    description?: string;
    groupType?: string;
    isOfficial?: boolean;
    recipientId?: string;
    recipientName?: string;
    recipientRole?: string;
    memberIds?: string[];
    crmResource?: { type: string; id: string };
  }): Promise<ApiResponse<{ conversation: Conversation }>> {
    return this.request("/messages/conversations", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  }

  /**
   * Get single conversation details and members
   */
  static async getConversation(
    conversationId: string,
  ): Promise<ApiResponse<{ conversation: Conversation; members: ConversationMember[] }>> {
    return this.request(`/messages/conversations/${conversationId}`, { method: "GET" });
  }

  /**
   * Update conversation metadata, pin, or mute state
   */
  static async updateConversation(
    conversationId: string,
    payload: {
      title?: string;
      description?: string;
      isPinned?: boolean;
      isMuted?: boolean;
      isArchived?: boolean;
    },
  ): Promise<ApiResponse<{ conversation: Conversation; membership: Partial<ConversationMember> }>> {
    return this.request(`/messages/conversations/${conversationId}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    });
  }

  /**
   * List paginated messages for a conversation
   */
  static async listMessages(
    conversationId: string,
    options: { limit?: number; beforeId?: string } = {},
  ): Promise<ApiResponse<{ messages: ChatMessage[]; count: number }>> {
    const params = new URLSearchParams();
    if (options.limit) params.set("limit", options.limit.toString());
    if (options.beforeId) params.set("beforeId", options.beforeId);
    const query = params.toString() ? `?${params.toString()}` : "";
    return this.request(`/messages/conversations/${conversationId}/messages${query}`, {
      method: "GET",
    });
  }

  /**
   * Send a new message
   */
  static async sendMessage(
    conversationId: string,
    payload: {
      content: string;
      replyToId?: string;
      attachments?: AttachmentItem[];
      messageType?: string;
      crmCard?: CrmCardPayload;
    },
  ): Promise<ApiResponse<{ message: ChatMessage }>> {
    return this.request(`/messages/conversations/${conversationId}/messages`, {
      method: "POST",
      body: JSON.stringify(payload),
    });
  }

  /**
   * Edit message content
   */
  static async editMessage(
    messageId: string,
    content: string,
    conversationId?: string,
  ): Promise<ApiResponse<{ message: ChatMessage }>> {
    return this.request(`/messages/messages/${messageId}`, {
      method: "PATCH",
      body: JSON.stringify({ content, conversationId }),
    });
  }

  /**
   * Soft-delete a message
   */
  static async deleteMessage(
    messageId: string,
    conversationId?: string,
  ): Promise<ApiResponse<{ success: boolean; messageId: string }>> {
    const query = conversationId ? `?conversationId=${encodeURIComponent(conversationId)}` : "";
    return this.request(`/messages/messages/${messageId}${query}`, {
      method: "DELETE",
    });
  }

  /**
   * Toggle emoji reaction
   */
  static async toggleReaction(
    messageId: string,
    emoji: string,
    conversationId?: string,
  ): Promise<ApiResponse<{ reactions: ChatMessage["reactions"] }>> {
    return this.request(`/messages/messages/${messageId}/reactions`, {
      method: "POST",
      body: JSON.stringify({ emoji, conversationId }),
    });
  }

  /**
   * Mark conversation as read
   */
  static async markConversationRead(
    conversationId: string,
    messageId?: string,
  ): Promise<ApiResponse<{ success: boolean; lastReadMessageId: string }>> {
    return this.request(`/messages/conversations/${conversationId}/read`, {
      method: "POST",
      body: JSON.stringify({ messageId }),
    });
  }

  /**
   * Search messages across user's authorized conversations
   */
  static async searchMessages(
    query: string,
  ): Promise<ApiResponse<{ messages: ChatMessage[]; count: number }>> {
    return this.request(`/messages/search?q=${encodeURIComponent(query)}`, { method: "GET" });
  }

  /**
   * Get eligible contacts directory for messaging and invitations
   */
  static async getEligibleContacts(): Promise<
    ApiResponse<{ contacts: ChatContact[]; count: number }>
  > {
    return this.request("/messages/contacts", { method: "GET" });
  }

  /**
   * Create an interactive Poll in a conversation
   */
  static async createPoll(
    conversationId: string,
    payload: { question: string; options: string[]; allowsMultiple?: boolean },
  ): Promise<ApiResponse<{ message: ChatMessage }>> {
    return this.request(`/messages/conversations/${conversationId}/poll`, {
      method: "POST",
      body: JSON.stringify(payload),
    });
  }

  /**
   * Cast or toggle a vote on a poll
   */
  static async votePoll(
    messageId: string,
    optionId: string,
    conversationId?: string,
  ): Promise<ApiResponse<{ poll: PollData }>> {
    return this.request(`/messages/messages/${messageId}/poll-vote`, {
      method: "POST",
      body: JSON.stringify({ optionId, conversationId }),
    });
  }

  /**
   * Pin or unpin a message
   */
  static async pinMessage(
    messageId: string,
    isPinned: boolean,
    conversationId?: string,
  ): Promise<ApiResponse<{ message: ChatMessage }>> {
    return this.request(`/messages/messages/${messageId}/pin`, {
      method: "POST",
      body: JSON.stringify({ isPinned, conversationId }),
    });
  }

  /**
   * Add a new member to an existing group conversation
   */
  static async addGroupMember(
    conversationId: string,
    payload: {
      userId: string;
      name?: string;
      role?: string;
      memberRole?: MemberRole;
    },
  ): Promise<ApiResponse<{ member: ConversationMember }>> {
    return this.request(`/messages/conversations/${conversationId}/members`, {
      method: "POST",
      body: JSON.stringify(payload),
    });
  }

  /**
   * Remove a member or leave a group conversation
   */
  static async removeGroupMember(
    conversationId: string,
    userId: string,
  ): Promise<ApiResponse<{ success: boolean; removedUserId: string }>> {
    const qs = encodeURIComponent(userId);
    return this.request(`/messages/conversations/${conversationId}/members?userId=${qs}`, {
      method: "DELETE",
    });
  }

  /**
   * Update a member's role (admin, moderator, member, read_only)
   */
  static async updateMemberRole(
    conversationId: string,
    userId: string,
    memberRole: MemberRole,
  ): Promise<ApiResponse<{ member: ConversationMember }>> {
    return this.request(`/messages/conversations/${conversationId}/members`, {
      method: "PATCH",
      body: JSON.stringify({ userId, memberRole }),
    });
  }

  /**
   * Convert an operational chat message into a tracked CRM follow-up Task
   */
  static async convertMessageToTask(
    messageId: string,
    payload: {
      title: string;
      assignedTo?: string;
      dueDate?: string;
      priority?: "low" | "medium" | "high";
      conversationId?: string;
    },
  ): Promise<ApiResponse<{ taskId: string; message: ChatMessage }>> {
    return this.request(`/messages/messages/${messageId}/convert-task`, {
      method: "POST",
      body: JSON.stringify(payload),
    });
  }
}

export type OtpPurpose = "password_reset" | "onboarding" | "account_activation" | "verification";

export interface OnboardingStepDetail {
  id: string;
  name: string;
  description: string;
  completed: boolean;
  required: boolean;
}

export interface OnboardingProgressData {
  cadetId: string;
  enrollmentId?: string;
  accountStatus: string;
  isComplete: boolean;
  completedStepsCount: number;
  totalStepsCount: number;
  progressPercentage: number;
  checklist: OnboardingStepDetail[];
  nextStep: OnboardingStepDetail | null;
  updatedAt?: string;
}

export interface LeaveRecordItem {
  id: string;
  cadetId: string;
  cadetName: string;
  category: string;
  startDate: string;
  endDate: string;
  reason: string;
  status: "Pending" | "Approved" | "Rejected";
  appliedOn: string;
  officerRemarks?: string;
  officerName?: string;
}

export interface DisciplineRecordItem {
  id: string;
  cadetId: string;
  cadetName: string;
  type: "Appreciation" | "Reward" | "Warning" | "Punishment";
  title: string;
  date: string;
  remarks: string;
  officerName: string;
}

export interface UserSessionProfile {
  id: string;
  email: string;
  role: string;
  name?: string;
}

export interface ActivityRecord {
  id: string;
  title: string;
  category: string;
  description: string;
  image_url?: string;
  location: string;
  start_time: string;
  end_time?: string;
  status: string;
  organizer?: string;
  created_at?: string;
}

export interface CalendarEventRecord {
  id: string;
  title: string;
  event_type: string;
  start_time: string;
  end_time: string;
  location: string;
  description?: string;
  is_all_day?: boolean;
}

export interface AnnualPlanRecord {
  id: string;
  plan_year: number;
  title: string;
  category: string;
  target_month: string;
  status: string;
  remarks?: string;
}

export interface StaffAttendanceRecord {
  id: string;
  staff_name: string;
  staff_role: string;
  date: string;
  clock_in: string;
  clock_out?: string | null;
  duty_location?: string;
  remarks?: string;
}

export interface AuditLogRecord {
  id: string;
  actor: string;
  action: string;
  target: string;
  ip: string;
  metadata?: Record<string, unknown>;
  created_at: string;
}

export interface CadetRegisterRecord {
  id: string;
  enrollmentId: string;
  batch: string | null;
  rank: string | null;
  fullName: string | null;
  gender: string | null;
  wing: string | null;
  mobile: string | null;
  email: string | null;
  dob: string | null;
  fatherName: string | null;
  motherName: string | null;
  nationality: string | null;
  institute: string | null;
  anoName: string | null;
  wingType: string | null;
  groupHq: string | null;
  address: string | null;
  city: string | null;
  state: string | null;
  pinCode: string | null;
  nearestRailwayStation: string | null;
  identificationMark: string | null;
  bloodGroup: string | null;
  medicalComplaint: string | null;
  nokName: string | null;
  nokRelationship: string | null;
  nokContact: string | null;
  nokAddress: string | null;
  sportsGames: string | null;
  coCurricular: string | null;
  willingMilitaryTraining: string | null;
  willingServeNcc: string | null;
  previouslyApplied: string | null;
  sbuId: string | null;
  course: string | null;
  branch: string | null;
  semester: string | null;
  section: string | null;
  ifscCode: string | null;
  accountHolderName: string | null;
  bankAccountNumber: string | null;
  aadhaarNumber: string | null;
  stipendReceived: string | null;
  performance: string | null;
  behaviour: string | null;
  participation: string | null;
  distinction: string | null;
}
