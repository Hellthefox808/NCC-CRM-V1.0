import { getAdmin } from "../../lib/ncc-db.ts";
import { mailer } from "../mail/mailer.ts";
import type {
  SendOtpPayload,
  SendApplicationAcknowledgementPayload,
  SendApplicationApprovedPayload,
  SendApplicationRejectedPayload,
  SendCorrectionRequiredPayload,
  SendOnboardingWelcomePayload,
  SendWelcomeEmailPayload,
  SendEnrollmentStatusPayload,
  SendCalendarInvitationPayload,
  SendEventCreatedPayload,
  SendEventUpdatedPayload,
  SendEventCancelledPayload,
  SendReminderPayload,
  SendImportantNoticePayload,
  SendAttendanceAlertPayload,
  SendPasswordResetPayload,
} from "../mail/types.ts";

export interface QueueJobPayload {
  jobType: string;
  recipient: string;
  payload: Record<string, unknown>;
  scheduledAt?: string;
}

/** Enqueues an email job into the database queue without blocking HTTP requests. */
export async function queueEmailJob(
  jobType: string,
  recipient: string,
  payload: Record<string, unknown>,
  scheduledAt?: string,
): Promise<{ success: boolean; jobId?: string; error?: string }> {
  try {
    const admin = await getAdmin();
    const { data, error } = await admin
      .from("email_jobs")
      .insert({
        job_type: jobType,
        recipient,
        payload,
        status: "PENDING",
        scheduled_at: scheduledAt || new Date().toISOString(),
      })
      .select("id")
      .single();

    if (error) throw error;

    // Trigger async non-blocking execution cycle
    setTimeout(() => {
      processPendingEmailJobs().catch((err) => console.error("[Background Job Queue Error]", err));
    }, 50);

    return { success: true, jobId: data.id };
  } catch (err: unknown) {
    console.error("[Queue Enqueue Error]", err);
    const errorMsg = err instanceof Error ? err.message : "Failed to enqueue email job";
    return { success: false, error: errorMsg };
  }
}

/** Enqueues multiple email jobs into the database queue in a single atomic batch insert. */
export async function queueEmailJobsBatch(
  jobs: Array<{
    jobType: string;
    recipient: string;
    payload: Record<string, unknown>;
    scheduledAt?: string;
  }>,
): Promise<{ success: boolean; enqueuedCount: number; error?: string }> {
  if (!jobs || jobs.length === 0) {
    return { success: true, enqueuedCount: 0 };
  }

  try {
    const admin = await getAdmin();
    const rows = jobs.map((job) => ({
      job_type: job.jobType,
      recipient: job.recipient,
      payload: job.payload,
      status: "PENDING",
      scheduled_at: job.scheduledAt || new Date().toISOString(),
    }));

    const { error } = await admin.from("email_jobs").insert(rows);
    if (error) throw error;

    // Trigger async non-blocking execution cycle
    setTimeout(() => {
      processPendingEmailJobs().catch((err) => console.error("[Background Job Queue Error]", err));
    }, 50);

    return { success: true, enqueuedCount: jobs.length };
  } catch (err: unknown) {
    console.error("[Queue Batch Enqueue Error]", err);
    const errorMsg = err instanceof Error ? err.message : "Failed to batch enqueue email jobs";
    return { success: false, enqueuedCount: 0, error: errorMsg };
  }
}

/** Processes pending email jobs from the database queue. */
export async function processPendingEmailJobs(): Promise<number> {
  try {
    const admin = await getAdmin();

    // Fetch up to 10 pending jobs scheduled for now or earlier
    const { data: jobs, error } = await admin
      .from("email_jobs")
      .select("*")
      .eq("status", "PENDING")
      .lte("scheduled_at", new Date().toISOString())
      .limit(10);

    if (error || !jobs || jobs.length === 0) return 0;

    const processResults = await Promise.all(
      jobs.map(async (job) => {
        // Mark as PROCESSING
        await admin
          .from("email_jobs")
          .update({
            status: "PROCESSING",
            attempts: (job.attempts || 0) + 1,
            processed_at: new Date().toISOString(),
          })
          .eq("id", job.id);

        let sendResult: { success: boolean; messageId?: string; error?: string };

        const rawPayload =
          job.payload && typeof job.payload === "object"
            ? (job.payload as Record<string, unknown>)
            : {};
        const mailPayload = {
          ...rawPayload,
          recipient:
            typeof rawPayload.recipient === "string" && rawPayload.recipient.trim()
              ? rawPayload.recipient
              : job.recipient,
        };

        try {
          switch (job.job_type) {
            case "sendOtp":
              sendResult = await mailer.sendOtp(mailPayload as unknown as SendOtpPayload);
              break;
            case "sendApplicationAcknowledgement":
              sendResult = await mailer.sendApplicationAcknowledgement(
                mailPayload as unknown as SendApplicationAcknowledgementPayload,
              );
              break;
            case "sendApplicationApproved":
              sendResult = await mailer.sendApplicationApproved(
                mailPayload as unknown as SendApplicationApprovedPayload,
              );
              break;
            case "sendApplicationRejected":
              sendResult = await mailer.sendApplicationRejected(
                mailPayload as unknown as SendApplicationRejectedPayload,
              );
              break;
            case "sendCorrectionRequired":
              sendResult = await mailer.sendCorrectionRequired(
                mailPayload as unknown as SendCorrectionRequiredPayload,
              );
              break;
            case "sendOnboardingWelcome":
              sendResult = await mailer.sendOnboardingWelcome(
                mailPayload as unknown as SendOnboardingWelcomePayload,
              );
              break;
            case "sendWelcomeEmail":
              sendResult = await mailer.sendWelcomeEmail(
                mailPayload as unknown as SendWelcomeEmailPayload,
              );
              break;
            case "sendEnrollmentStatus":
              sendResult = await mailer.sendEnrollmentStatus(
                mailPayload as unknown as SendEnrollmentStatusPayload,
              );
              break;
            case "sendCalendarInvitation":
              sendResult = await mailer.sendCalendarInvitation(
                mailPayload as unknown as SendCalendarInvitationPayload,
              );
              break;
            case "sendEventCreated":
              sendResult = await mailer.sendEventCreated(
                mailPayload as unknown as SendEventCreatedPayload,
              );
              break;
            case "sendEventUpdated":
              sendResult = await mailer.sendEventUpdated(
                mailPayload as unknown as SendEventUpdatedPayload,
              );
              break;
            case "sendEventCancelled":
              sendResult = await mailer.sendEventCancelled(
                mailPayload as unknown as SendEventCancelledPayload,
              );
              break;
            case "sendReminder":
              sendResult = await mailer.sendReminder(mailPayload as unknown as SendReminderPayload);
              break;
            case "sendImportantNotice":
              sendResult = await mailer.sendImportantNotice(
                mailPayload as unknown as SendImportantNoticePayload,
              );
              break;
            case "sendAttendanceAlert":
              sendResult = await mailer.sendAttendanceAlert(
                mailPayload as unknown as SendAttendanceAlertPayload,
              );
              break;
            case "sendPasswordReset":
              sendResult = await mailer.sendPasswordReset(
                mailPayload as unknown as SendPasswordResetPayload,
              );
              break;
            default:
              sendResult = { success: false, error: `Unknown job type: ${job.job_type}` };
          }
        } catch (err: unknown) {
          const errorMsg = err instanceof Error ? err.message : "Execution error";
          sendResult = { success: false, error: errorMsg };
        }

        if (sendResult.success) {
          await admin
            .from("email_jobs")
            .update({
              status: "COMPLETED",
              processed_at: new Date().toISOString(),
            })
            .eq("id", job.id);

          // Record audit delivery log
          await admin.from("email_delivery_logs").insert({
            email_job_id: job.id,
            recipient: job.recipient,
            subject:
              typeof job.payload === "object" && job.payload && "subject" in job.payload
                ? String((job.payload as Record<string, unknown>).subject)
                : job.job_type,
            status: "SENT",
            smtp_message_id: sendResult.messageId || null,
          });

          return true;
        } else {
          const isMaxAttempts = (job.attempts || 0) + 1 >= 3;
          await admin
            .from("email_jobs")
            .update({
              status: isMaxAttempts ? "FAILED" : "PENDING",
              error_message: sendResult.error,
            })
            .eq("id", job.id);

          await admin.from("email_delivery_logs").insert({
            email_job_id: job.id,
            recipient: job.recipient,
            subject:
              typeof job.payload === "object" && job.payload && "subject" in job.payload
                ? String((job.payload as Record<string, unknown>).subject)
                : job.job_type,
            status: "FAILED",
            error_details: sendResult.error,
          });

          return false;
        }
      }),
    );

    const processedCount = processResults.filter(Boolean).length;
    return processedCount;
  } catch (err) {
    console.error("[Background Email Processor Exception]", err);
    return 0;
  }
}
