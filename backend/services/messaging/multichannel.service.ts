/**
 * Multi-Channel Dispatch Engine for 19 JHR BN NCC Portal.
 * Handles unified Email, WhatsApp, and SMS dispatches upon application submission.
 */

import { mailer } from "@backend/services/mail/mailer";
import { maskMobile } from "@backend/lib/auth-session.server";

export interface MultiChannelDispatchPayload {
  applicationId: string; // 18-digit Application Number
  fullName: string;
  email: string;
  mobile: string;
  sbuCourse?: string;
  submissionDate?: string;
}

export interface MultiChannelDispatchResult {
  email: { success: boolean; messageId?: string; error?: string };
  whatsapp: { success: boolean; messageId?: string; status: string };
  sms: { success: boolean; messageId?: string; status: string };
}

/**
 * Format 18-digit application number cleanly for display (e.g., 192026-0812-98471625)
 */
export function formatApplicationNo(appNo: string): string {
  const digits = appNo.replace(/\D/g, "");
  if (digits.length === 18) {
    return `${digits.slice(0, 6)}-${digits.slice(6, 10)}-${digits.slice(10)}`;
  }
  return appNo;
}

/**
 * Multi-Channel Dispatcher: Email + WhatsApp + SMS
 */
export async function sendMultiChannelApplicationConfirmation(
  payload: MultiChannelDispatchPayload,
): Promise<MultiChannelDispatchResult> {
  const dateStr = payload.submissionDate || new Date().toISOString().slice(0, 10);
  const trackingUrl = `https://ncc.sbu.ac.in/?track=${payload.applicationId}`;

  // 1. Email Dispatch
  let emailResult = {
    success: false,
    messageId: undefined as string | undefined,
    error: undefined as string | undefined,
  };
  try {
    const res = await mailer.sendApplicationAcknowledgement({
      recipient: payload.email,
      applicantName: payload.fullName,
      applicationId: payload.applicationId,
      submissionDate: dateStr,
    });
    emailResult = { success: res.success, messageId: res.messageId, error: res.error };
  } catch (err: unknown) {
    console.error("[MultiChannel] Email Dispatch Error:", err);
    emailResult = { success: false, messageId: undefined, error: "Email dispatch failed" };
  }

  // 2. WhatsApp / SMS are SIMULATED (no gateway configured): log only a
  // masked destination, never the full mobile or message body, and report
  // the dispatch honestly as not sent.
  console.info(`[WhatsApp Simulated] To: ${maskMobile(payload.mobile)} (not sent)`);
  const whatsappResult = {
    success: false,
    messageId: undefined as string | undefined,
    status: "SIMULATED_NOT_SENT",
  };

  console.info(`[SMS Simulated] To: ${maskMobile(payload.mobile)} (not sent)`);
  const smsResult = {
    success: false,
    messageId: undefined as string | undefined,
    status: "SIMULATED_NOT_SENT",
  };

  return {
    email: emailResult,
    whatsapp: whatsappResult,
    sms: smsResult,
  };
}
