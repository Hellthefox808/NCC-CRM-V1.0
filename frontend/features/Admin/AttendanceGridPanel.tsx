import React, { useCallback, useEffect, useMemo, useState } from "react";
import { AlertCircle, CheckCircle2, Download, Loader2, RefreshCw, Save } from "lucide-react";
import { EnterpriseDataPlatform } from "@backend/services/dataPlatform";
import type { CadetRecord } from "@/types";
import {
  ATTENDANCE_SESSIONS,
  deriveCadetBatchLabel,
  filterAttendanceRoster,
  fromAttendanceApiStatus,
  getAttendanceCadetKey,
  summarizeAttendanceGrid,
  toAttendanceApiEntry,
  type AttendanceMarkCode,
} from "./attendanceHelpers";

interface AttendanceGridPanelProps {
  enrollments: CadetRecord[];
  attendanceDate: string;
  setAttendanceDate: (date: string) => void;
  selectedBatch: string;
  setSelectedBatch: (batch: string) => void;
  showToast: (msg: string) => void;
}

const MARK_OPTIONS: Array<{
  code: AttendanceMarkCode;
  label: string;
  activeClass: string;
}> = [
  {
    code: "UNMARKED",
    label: "Unmarked",
    activeClass: "bg-zinc-700 text-zinc-100 border-zinc-500/40",
  },
  {
    code: "P",
    label: "P (Present)",
    activeClass: "bg-emerald-600 text-white border-emerald-400/40",
  },
  {
    code: "A",
    label: "A (Absent)",
    activeClass: "bg-red-600 text-white border-red-400/40",
  },
  {
    code: "L",
    label: "L (Leave)",
    activeClass: "bg-amber-600 text-white border-amber-400/40",
  },
  {
    code: "OD",
    label: "OD (Duty)",
    activeClass: "bg-blue-600 text-white border-blue-400/40",
  },
];

export const AttendanceGridPanel: React.FC<AttendanceGridPanelProps> = ({
  enrollments,
  attendanceDate,
  setAttendanceDate,
  selectedBatch,
  setSelectedBatch,
  showToast,
}) => {
  const [sessionName, setSessionName] = useState<string>("parade");
  const [marks, setMarks] = useState<Record<string, AttendanceMarkCode>>({});
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false);
  const [confirmBulkPresent, setConfirmBulkPresent] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [saveReceipt, setSaveReceipt] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  const visibleRoster = useMemo(
    () => filterAttendanceRoster(enrollments, selectedBatch),
    [enrollments, selectedBatch],
  );

  const summary = useMemo(
    () => summarizeAttendanceGrid(visibleRoster, marks),
    [visibleRoster, marks],
  );

  const loadPersistedSession = useCallback(async () => {
    setIsLoading(true);
    setSaveError(null);
    setConfirmBulkPresent(false);
    try {
      const res = await EnterpriseDataPlatform.getAttendanceRecords({
        date: attendanceDate,
        session: sessionName,
      });
      if (res.success && res.data?.records) {
        const next: Record<string, AttendanceMarkCode> = {};
        for (const rec of res.data.records) {
          next[rec.cadetId] = fromAttendanceApiStatus(rec.status, rec.remarks);
        }
        setMarks(next);
        setHasUnsavedChanges(false);
      } else {
        setSaveError(res.error || "Could not load saved attendance for this date and session.");
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Network error";
      setSaveError(`Could not load saved attendance (${msg}). Showing local session state.`);
    } finally {
      setIsLoading(false);
    }
  }, [attendanceDate, sessionName]);

  useEffect(() => {
    void loadPersistedSession();
  }, [loadPersistedSession]);

  const setCadetMark = (cadet: CadetRecord, code: AttendanceMarkCode) => {
    const key = getAttendanceCadetKey(cadet);
    setMarks((prev) => ({ ...prev, [key]: code }));
    setHasUnsavedChanges(true);
    setSaveReceipt(null);
    setSaveError(null);
  };

  const applyAllPresent = () => {
    const updated: Record<string, AttendanceMarkCode> = { ...marks };
    for (const cadet of visibleRoster) {
      updated[getAttendanceCadetKey(cadet)] = "P";
    }
    setMarks(updated);
    setHasUnsavedChanges(true);
    setConfirmBulkPresent(false);
    setSaveReceipt(null);
    showToast(
      `Staged Present (P) for ${visibleRoster.length} cadets. Click Save Attendance to store.`,
    );
  };

  const handleSaveAttendance = async () => {
    const entries = visibleRoster
      .map((cadet) => {
        const key = getAttendanceCadetKey(cadet);
        const code = marks[key] ?? marks[cadet.id] ?? "UNMARKED";
        return toAttendanceApiEntry(cadet, code);
      })
      .filter((entry): entry is NonNullable<typeof entry> => entry !== null);

    if (entries.length === 0) {
      setSaveError("Mark at least one cadet before saving.");
      return;
    }

    setIsSaving(true);
    setSaveError(null);
    setSaveReceipt(null);
    try {
      const res = await EnterpriseDataPlatform.markAttendance({
        date: attendanceDate,
        session: sessionName,
        entries,
      });
      if (!res.success) {
        throw new Error(res.error || "Attendance could not be confirmed by server.");
      }
      setHasUnsavedChanges(false);
      const savedCount = res.data?.count ?? entries.length;
      const unmarkedNote = summary.unmarked > 0 ? ` · ${summary.unmarked} still unmarked` : "";
      const receipt = `Attendance saved for ${savedCount} cadet${savedCount === 1 ? "" : "s"}${unmarkedNote}.`;
      setSaveReceipt(receipt);
      showToast(receipt);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Network error";
      setSaveError(
        `We couldn't save attendance (${msg}). Your marks are kept on screen — retry when ready.`,
      );
    } finally {
      setIsSaving(false);
    }
  };

  const handleExportAttendanceCsv = async () => {
    setIsExporting(true);
    setSaveError(null);
    try {
      const url = EnterpriseDataPlatform.getAttendanceExportUrl({
        date: attendanceDate,
        session: sessionName,
      });
      const res = await fetch(url, { credentials: "same-origin" });
      if (!res.ok) {
        const errPayload = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(errPayload?.error || `Export failed (HTTP ${res.status})`);
      }
      const contentType = res.headers.get("content-type") || "";
      if (!contentType.includes("text/csv")) {
        throw new Error("Unexpected response type from attendance export.");
      }
      const blob = await res.blob();
      const objectUrl = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = objectUrl;
      link.download = `NCC_19JHR_BN_Attendance_${attendanceDate}_${sessionName}.csv`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(objectUrl);
      showToast(`Downloaded attendance CSV for ${attendanceDate} (${sessionName}).`);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Export failed";
      setSaveError(`Attendance export failed: ${msg}`);
    } finally {
      setIsExporting(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="glass-card-classic rounded-2xl p-6 shadow-lg space-y-5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-white/10 pb-4">
          <div>
            <h2 className="text-xl sm:text-2xl font-extrabold text-white tracking-tight">
              Parade Attendance Muster Roll
            </h2>
            <p className="text-xs text-zinc-400">
              Unmarked until recorded — filter by date, session, and batch before saving
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void loadPersistedSession()}
              disabled={isLoading}
              className="px-3 py-2 glass-pill text-zinc-200 hover:text-white rounded-xl text-xs font-semibold border border-white/15 flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? "animate-spin" : ""}`} />
              <span>Reload</span>
            </button>
            <button
              type="button"
              onClick={() => setConfirmBulkPresent((v) => !v)}
              disabled={visibleRoster.length === 0}
              className="px-3.5 py-2 bg-emerald-600/20 border border-emerald-500/35 hover:bg-emerald-600/35 text-emerald-200 rounded-xl text-xs font-semibold cursor-pointer transition-colors disabled:opacity-40"
            >
              Mark All Present
            </button>
            <button
              type="button"
              onClick={() => void handleSaveAttendance()}
              disabled={isSaving || visibleRoster.length === 0}
              className="px-4 py-2 bg-blue-600 hover:bg-blue-500 text-white rounded-xl text-xs font-semibold flex items-center gap-1.5 shadow-sm cursor-pointer transition-colors disabled:opacity-50"
            >
              {isSaving ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Save className="w-3.5 h-3.5" />
              )}
              <span>{hasUnsavedChanges ? "Save Attendance*" : "Save Attendance"}</span>
            </button>
            <button
              type="button"
              onClick={() => void handleExportAttendanceCsv()}
              disabled={isExporting}
              className="px-3.5 py-2 glass-pill text-blue-200 border border-blue-500/35 hover:bg-white/10 rounded-xl text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition-colors disabled:opacity-50"
            >
              <Download className="w-3.5 h-3.5" />
              <span>{isExporting ? "Exporting..." : "Export CSV"}</span>
            </button>
          </div>
        </div>

        {/* Inline Bulk-Edit Confirmation Bar */}
        {confirmBulkPresent && (
          <div
            role="region"
            aria-label="Confirm bulk attendance action"
            className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl bg-amber-500/12 border border-amber-500/35 px-4 py-3 text-xs text-amber-100"
          >
            <span>
              Stage <strong>Present (P)</strong> for all{" "}
              <strong className="numeric">{visibleRoster.length}</strong> visible cadets on{" "}
              <strong className="numeric">{attendanceDate}</strong>? Existing staged marks in this
              view will be replaced.
            </span>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setConfirmBulkPresent(false)}
                className="px-3 py-1.5 rounded-lg glass-pill text-zinc-200 hover:bg-white/10 font-semibold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={applyAllPresent}
                className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-semibold cursor-pointer"
              >
                Confirm Mark All
              </button>
            </div>
          </div>
        )}

        {/* Filter Bar: Date, Session, Batch */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 glass-panel p-4 rounded-xl border border-white/10">
          <div>
            <label
              htmlFor="attendance-date-input"
              className="text-[11px] font-bold text-zinc-300 uppercase tracking-wide"
            >
              Parade Date
            </label>
            <input
              id="attendance-date-input"
              type="date"
              value={attendanceDate}
              onChange={(e) => setAttendanceDate(e.target.value)}
              className="w-full mt-1.5 px-3 py-2 glass-input rounded-xl text-xs font-medium"
            />
          </div>

          <div>
            <label
              htmlFor="attendance-session-select"
              className="text-[11px] font-bold text-zinc-300 uppercase tracking-wide"
            >
              Parade / Session
            </label>
            <select
              id="attendance-session-select"
              value={sessionName}
              onChange={(e) => setSessionName(e.target.value)}
              className="w-full mt-1.5 px-3 py-2 glass-input rounded-xl text-xs font-medium"
            >
              {ATTENDANCE_SESSIONS.map((s) => (
                <option key={s.id} value={s.id} className="bg-[#0b1329] text-white">
                  {s.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="attendance-batch-select"
              className="text-[11px] font-bold text-zinc-300 uppercase tracking-wide"
            >
              Batch Filter
            </label>
            <select
              id="attendance-batch-select"
              value={selectedBatch}
              onChange={(e) => setSelectedBatch(e.target.value)}
              className="w-full mt-1.5 px-3 py-2 glass-input rounded-xl text-xs font-medium"
            >
              <option value="All" className="bg-[#0b1329] text-white">
                All Batches ({enrollments.length})
              </option>
              <option value="Batch I (3rd Year)" className="bg-[#0b1329] text-white">
                Batch I (3rd Year &apos;C&apos; Cert)
              </option>
              <option value="Batch II (2nd Year)" className="bg-[#0b1329] text-white">
                Batch II (2nd Year &apos;B&apos; Cert)
              </option>
              <option value="Batch III (1st Year)" className="bg-[#0b1329] text-white">
                Batch III (1st Year Probationers)
              </option>
            </select>
          </div>
        </div>

        {/* Honest Live Roster Summary Strip */}
        <div className="flex flex-wrap items-center gap-2 text-[11px] font-semibold">
          <span className="glass-pill px-3 py-1 rounded-full text-zinc-200 numeric">
            Roster: {summary.total}
          </span>
          <span className="glass-badge-emerald px-3 py-1 rounded-full numeric">
            Present: {summary.present}
          </span>
          <span className="glass-badge-red px-3 py-1 rounded-full numeric">
            Absent: {summary.absent}
          </span>
          <span className="glass-badge-amber px-3 py-1 rounded-full numeric">
            Leave: {summary.leave}
          </span>
          <span className="glass-badge-blue px-3 py-1 rounded-full numeric">
            OD: {summary.officialDuty}
          </span>
          <span className="px-3 py-1 rounded-full bg-white/8 border border-white/15 text-zinc-300 numeric">
            Unmarked: {summary.unmarked}
          </span>
          {hasUnsavedChanges && (
            <span className="ml-auto text-amber-300 font-bold">
              Unsaved changes on {attendanceDate} ({sessionName})
            </span>
          )}
        </div>

        {saveError && (
          <div
            role="alert"
            className="flex items-center gap-2 rounded-xl bg-red-500/15 border border-red-500/35 px-4 py-3 text-xs text-red-200"
          >
            <AlertCircle className="w-4 h-4 text-red-400 shrink-0" />
            <span>{saveError}</span>
          </div>
        )}

        {saveReceipt && (
          <div
            role="status"
            className="flex items-center gap-2 rounded-xl bg-emerald-500/15 border border-emerald-500/35 px-4 py-3 text-xs text-emerald-200"
          >
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            <span>{saveReceipt}</span>
          </div>
        )}

        {/* Attendance Marking Grid with Sticky Header */}
        <div className="overflow-auto max-h-[560px] border border-white/10 rounded-2xl glass-table-container">
          <table className="w-full text-left text-xs">
            <thead className="sticky top-0 z-10 bg-[#0b1224] text-zinc-300 font-bold uppercase text-[11px] tracking-wider border-b border-white/10">
              <tr>
                <th className="py-3 px-4">Cadet / App ID</th>
                <th className="py-3 px-4">Cadet Name</th>
                <th className="py-3 px-4">Wing / Batch</th>
                <th className="py-3 px-4">Course</th>
                <th className="py-3 px-4">
                  Status ({attendanceDate} • {sessionName})
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/6">
              {visibleRoster.map((cadet) => {
                const key = getAttendanceCadetKey(cadet);
                const status = marks[key] ?? marks[cadet.id] ?? "UNMARKED";
                return (
                  <tr key={cadet.id} className="hover:bg-white/5 transition-colors">
                    <td className="py-3 px-4 font-mono numeric font-semibold text-zinc-300">
                      {key}
                    </td>
                    <td className="py-3 px-4 font-bold text-white">{cadet.fullName}</td>
                    <td className="py-3 px-4">
                      <span className="text-blue-300 font-semibold">{cadet.gender}</span>
                      <span className="text-zinc-500 mx-1">·</span>
                      <span className="text-zinc-400">{deriveCadetBatchLabel(cadet.sbuYear)}</span>
                    </td>
                    <td className="py-3 px-4 text-zinc-300">{cadet.sbuCourse}</td>
                    <td className="py-3 px-4">
                      <div
                        role="group"
                        aria-label={`Attendance status for ${cadet.fullName}`}
                        className="inline-flex flex-wrap gap-1 glass-panel p-1 rounded-xl border border-white/10"
                      >
                        {MARK_OPTIONS.map((opt) => {
                          const isSelected = status === opt.code;
                          return (
                            <button
                              key={opt.code}
                              type="button"
                              aria-pressed={isSelected}
                              onClick={() => setCadetMark(cadet, opt.code)}
                              className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold cursor-pointer transition-colors border ${
                                isSelected
                                  ? opt.activeClass
                                  : "border-transparent text-zinc-400 hover:text-white hover:bg-white/6"
                              }`}
                            >
                              {opt.label}
                            </button>
                          );
                        })}
                      </div>
                    </td>
                  </tr>
                );
              })}
              {visibleRoster.length === 0 && (
                <tr>
                  <td colSpan={5} className="py-10 text-center text-zinc-400">
                    No cadets match the selected batch filter.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
