import { getAdmin } from "../../lib/ncc-db.ts";
import { queueEmailJobsBatch } from "../queue/queue.service.ts";

export interface ReminderDispatcherPayload {
  reminderId: string;
  eventId: string;
  eventTitle: string;
  startTime: string;
  location: string;
  offsetMinutes: number;
  channel: string;
  recipientScope: string;
}

export async function dispatchReminder(payload: ReminderDispatcherPayload): Promise<boolean> {
  let admin: Awaited<ReturnType<typeof getAdmin>> | undefined;
  try {
    admin = await getAdmin();
    const timeText =
      payload.offsetMinutes === 1440
        ? "24 hours before"
        : payload.offsetMinutes === 120
          ? "2 hours before"
          : payload.offsetMinutes === 30
            ? "30 minutes before"
            : payload.offsetMinutes === 0
              ? "starting now"
              : `${payload.offsetMinutes} minutes before`;

    // 1. Create in-app notification record (polled by clients; no socket push)
    const { data: notifData } = await admin
      .from("notifications")
      .insert({
        title: `Upcoming Event: ${payload.eventTitle}`,
        category: "Schedule Reminder",
        priority: payload.offsetMinutes <= 30 ? "HIGH" : "NORMAL",
        body: `Event '${payload.eventTitle}' is scheduled to start at ${new Date(payload.startTime).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} at ${payload.location}.`,
        action_type: "schedule",
        action_label: "View Calendar",
      })
      .select("id")
      .single();

    void notifData;

    // 2. In-app notification row above is the delivery record; there is
    // no realtime socket push (removed). Clients poll / refresh.

    // 3. Dispatch via Email if channel is EMAIL or BOTH
    if (payload.channel === "EMAIL" || payload.channel === "BOTH") {
      // Retrieve target recipients based on scope
      let recipients: string[] = [];

      if (payload.recipientScope === "ALL_CADETS") {
        const { data: cadets } = await admin
          .from("cadet_enrollments")
          .select("email")
          .not("email", "is", null);
        recipients = (cadets ?? [])
          .map((c: Record<string, unknown>) => c.email as string)
          .filter(Boolean);
      }

      // Default fallback recipient if list is empty
      if (recipients.length === 0) {
        recipients = ["cadet@sbu.ac.in"];
      }

      const emailJobs = recipients.map((email) => ({
        jobType: "sendReminder",
        recipient: email,
        payload: {
          eventTitle: payload.eventTitle,
          startTime: payload.startTime,
          location: payload.location,
          reminderTimeText: timeText,
          eventId: payload.eventId,
        },
      }));

      await queueEmailJobsBatch(emailJobs);
    }

    // 4. Update reminder status in DB to SENT
    await admin
      .from("calendar_event_reminders")
      .update({
        status: "SENT",
        sent_at: new Date().toISOString(),
      })
      .eq("id", payload.reminderId);

    return true;
  } catch (err) {
    console.error("[Reminder Dispatcher Error]", err);
    if (admin) {
      try {
        await admin
          .from("calendar_event_reminders")
          .update({ status: "FAILED" })
          .eq("id", payload.reminderId);
      } catch {
        // ignore failure during secondary error handling update
      }
    }
    return false;
  }
}
