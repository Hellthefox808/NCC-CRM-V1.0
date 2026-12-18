/**
 * Chat Authentication and Session Resolution Helper.
 *
 * Identity is session-only: the HttpOnly `ncc_session` cookie resolved
 * against `app_sessions` (via requireOfficer / requireCadetSession).
 * Hardcoded dev tokens and client identity headers are NOT accepted — they
 * were removed in the P0 hardening pass; any such request is unauthenticated.
 */
import { requireOfficer, requireCadetSession } from "./cadet-registry.server.ts";

export interface ResolvedChatUser {
  id: string;
  name: string;
  role: string;
}

export async function resolveChatUser(request: Request): Promise<ResolvedChatUser | null> {
  const officerGate = await requireOfficer(request);
  if (officerGate.ok) {
    return {
      id: "officer_ano",
      name: officerGate.officerName || "Associate NCC Officer (ANO)",
      role: "ADMIN",
    };
  }

  const cadetGate = await requireCadetSession(request);
  if (cadetGate.ok) {
    return {
      id: cadetGate.cadetId || "cadet_default",
      name: "NCC Cadet",
      role: "CADET",
    };
  }

  return null;
}
