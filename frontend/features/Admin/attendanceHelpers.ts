import type { CadetRecord } from "@/types";

export type AttendanceMarkCode = "UNMARKED" | "P" | "A" | "L" | "OD";

export type AttendanceBatchFilter =
  "All" | "Batch I (3rd Year)" | "Batch II (2nd Year)" | "Batch III (1st Year)";

export const ATTENDANCE_SESSIONS = [
  { id: "parade", label: "Parade Muster" },
  { id: "morning", label: "Morning Drill" },
  { id: "afternoon", label: "Afternoon Theory" },
  { id: "firing", label: "Range / Firing" },
] as const;

export function deriveCadetBatchLabel(
  sbuYear?: string | null,
): "Batch I (3rd Year)" | "Batch II (2nd Year)" | "Batch III (1st Year)" {
  const year = String(sbuYear || "");
  if (year.includes("3rd") || /\b3\b/.test(year)) return "Batch I (3rd Year)";
  if (year.includes("2nd") || /\b2\b/.test(year)) return "Batch II (2nd Year)";
  return "Batch III (1st Year)";
}

export function filterAttendanceRoster(
  enrollments: CadetRecord[],
  batchFilter: string,
): CadetRecord[] {
  if (!batchFilter || batchFilter === "All") return enrollments;
  return enrollments.filter((cadet) => deriveCadetBatchLabel(cadet.sbuYear) === batchFilter);
}

/** Prefer the official regimental ID once assigned, falling back to application ID. */
export function getAttendanceCadetKey(cadet: CadetRecord): string {
  return cadet.enrollmentNo?.trim() || cadet.id;
}

/**
 * Maps UI mark codes onto the PostgreSQL `cadet_attendance` schema
 * (`status IN ('present', 'absent', 'leave')`). Official Duty ("OD") is
 * recorded as `present` with an explicit `"Official Duty"` remark tag.
 */
export function toAttendanceApiEntry(
  cadet: CadetRecord,
  code: AttendanceMarkCode,
): { cadetId: string; status: "present" | "absent" | "leave"; remarks: string } | null {
  if (code === "UNMARKED") return null;
  const cadetId = getAttendanceCadetKey(cadet);
  if (code === "A") return { cadetId, status: "absent", remarks: "" };
  if (code === "L") return { cadetId, status: "leave", remarks: "Excused / Leave" };
  if (code === "OD") return { cadetId, status: "present", remarks: "Official Duty" };
  return { cadetId, status: "present", remarks: "" };
}

export function fromAttendanceApiStatus(status: string, remarks?: string): AttendanceMarkCode {
  if (status === "absent") return "A";
  if (status === "leave") return "L";
  if (status === "present") {
    return /official duty/i.test(remarks || "") ? "OD" : "P";
  }
  return "UNMARKED";
}

export function summarizeAttendanceGrid(
  roster: CadetRecord[],
  marks: Record<string, AttendanceMarkCode>,
): {
  total: number;
  present: number;
  absent: number;
  leave: number;
  officialDuty: number;
  unmarked: number;
} {
  let present = 0;
  let absent = 0;
  let leave = 0;
  let officialDuty = 0;
  let unmarked = 0;

  for (const cadet of roster) {
    const code = marks[getAttendanceCadetKey(cadet)] ?? marks[cadet.id] ?? "UNMARKED";
    if (code === "P") present += 1;
    else if (code === "A") absent += 1;
    else if (code === "L") leave += 1;
    else if (code === "OD") officialDuty += 1;
    else unmarked += 1;
  }

  return {
    total: roster.length,
    present,
    absent,
    leave,
    officialDuty,
    unmarked,
  };
}
