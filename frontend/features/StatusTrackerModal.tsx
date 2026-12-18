import React, { useCallback, useEffect, useState } from "react";
import { AlertCircle, CheckCircle2, Search, X } from "lucide-react";
import { EnterpriseDataPlatform } from "@backend/services/dataPlatform";

interface StatusTrackerModalProps {
  isOpen?: boolean;
  initialQuery?: string;
  onClose: () => void;
}

/** Minimal public status response (masked name + status only). */
interface TrackedStatus {
  applicationNumber: string;
  enrollmentNo?: string;
  fullName: string;
  status: string;
  applicationDate: string;
}

export const StatusTrackerModal: React.FC<StatusTrackerModalProps> = ({
  isOpen = false,
  initialQuery = "",
  onClose,
}) => {
  const [query, setQuery] = useState(initialQuery);
  const [dateOfBirth, setDateOfBirth] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [record, setRecord] = useState<TrackedStatus | null>(null);
  const [errorMsg, setErrorMsg] = useState("");

  useEffect(() => {
    setQuery(initialQuery);
  }, [initialQuery]);

  const handleSearch = useCallback(async () => {
    const applicationNo = query.trim();
    if (!applicationNo) {
      setErrorMsg("Please enter your application number.");
      return;
    }
    if (!dateOfBirth) {
      setErrorMsg("Please enter your date of birth. Both are required to track status.");
      return;
    }

    setIsLoading(true);
    setErrorMsg("");
    setRecord(null);

    try {
      const res = await EnterpriseDataPlatform.trackStatus(applicationNo, dateOfBirth);
      if (!res.success || !res.data?.record) {
        throw new Error(res.error || "No application found matching those details.");
      }
      setRecord(res.data.record);
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : "No application found matching those details.";
      setErrorMsg(message);
    } finally {
      setIsLoading(false);
    }
  }, [query, dateOfBirth]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const inputClass =
    "w-full bg-muted/50 border border-border rounded-xl p-2.5 text-xs font-semibold text-foreground placeholder:text-muted-foreground focus:ring-2 focus:ring-primary focus:border-primary focus:outline-hidden transition-all";

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="status-tracker-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4"
    >
      <div className="bg-card text-card-foreground rounded-2xl max-w-xl w-full p-6 space-y-6 shadow-2xl border border-border text-left relative overflow-hidden">
        <div className="absolute top-0 inset-x-0 h-1 regimental-tricolor-gradient" />

        <div className="flex justify-between items-center border-b border-border pb-3 pt-1">
          <div className="flex items-center space-x-2">
            <CheckCircle2 className="w-5 h-5 text-primary" />
            <h3 id="status-tracker-modal-title" className="text-base font-bold text-foreground">
              Track NCC Enrollment Status
            </h3>
          </div>
          <button
            onClick={onClose}
            aria-label="Close status tracker"
            className="text-muted-foreground hover:text-foreground hover:bg-muted p-1.5 rounded-lg transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="space-y-3">
          <div className="space-y-2">
            <label
              htmlFor="status-search-input"
              className="block text-xs font-bold text-foreground/80"
            >
              Application number:
            </label>
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="e.g. your 18-digit application number"
              autoComplete="off"
              className={`${inputClass} font-mono`}
              onKeyDown={(e) => e.key === "Enter" && handleSearch()}
              id="status-search-input"
            />
          </div>
          <div className="space-y-2">
            <label
              htmlFor="status-dob-input"
              className="block text-xs font-bold text-foreground/80"
            >
              Date of birth:
            </label>
            <input
              type="date"
              value={dateOfBirth}
              onChange={(e) => setDateOfBirth(e.target.value)}
              autoComplete="bday"
              aria-describedby="status-dob-hint"
              className={inputClass}
              onKeyDown={(e) => e.key === "Enter" && handleSearch()}
              id="status-dob-input"
            />
            <p id="status-dob-hint" className="text-[11px] text-muted-foreground">
              Required with your application number so only you can view your status.
            </p>
          </div>
          <button
            onClick={() => handleSearch()}
            disabled={isLoading}
            className="bg-primary hover:bg-primary/90 text-primary-foreground font-bold px-4 py-2.5 rounded-xl text-xs flex items-center space-x-1.5 cursor-pointer disabled:opacity-50 transition-colors shadow-sm"
            id="status-search-btn"
          >
            <Search className="w-4 h-4" />
            <span>Search</span>
          </button>
        </div>

        {isLoading && (
          <div className="text-center py-6 text-xs text-muted-foreground font-semibold flex items-center justify-center gap-2">
            <div className="w-4 h-4 border-2 border-primary border-t-transparent rounded-full animate-spin" />
            <span>Checking your application status...</span>
          </div>
        )}

        <div aria-live="polite">
          {errorMsg && (
            <div
              role="alert"
              className="p-3 bg-destructive/10 border border-destructive/20 text-destructive rounded-xl text-xs font-medium flex items-center space-x-2"
            >
              <AlertCircle className="w-4 h-4 text-destructive shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          {record && (
            <div className="bg-muted/40 border border-border rounded-xl p-5 space-y-4">
              <div className="flex items-center justify-between border-b border-border pb-3">
                <div>
                  <p className="text-[10px] font-bold text-muted-foreground uppercase tracking-wider">
                    Application Number
                  </p>
                  <p className="text-base font-black text-foreground font-mono">
                    {record.applicationNumber}
                  </p>
                </div>
                <span
                  className={`px-3 py-1 rounded-full text-xs font-bold border ${
                    record.status === "Enrolled" || record.status === "Selected"
                      ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border-emerald-500/30"
                      : record.status === "Rejected"
                        ? "bg-destructive/15 text-destructive border-destructive/30"
                        : "bg-primary/15 text-primary border-primary/30"
                  }`}
                >
                  {record.status}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-3 text-xs">
                <div>
                  <span className="text-muted-foreground font-medium block">Applicant:</span>
                  <span className="font-bold text-foreground">{record.fullName}</span>
                </div>
                <div>
                  <span className="text-muted-foreground font-medium block">Applied on:</span>
                  <span className="font-semibold text-foreground">{record.applicationDate}</span>
                </div>
              </div>

              {record.enrollmentNo && (
                <div className="bg-emerald-500/10 border border-emerald-500/20 p-3 rounded-lg text-xs">
                  <span className="text-emerald-700 dark:text-emerald-400 font-semibold block">
                    Official Regimental Number:
                  </span>
                  <span className="text-base font-black text-emerald-800 dark:text-emerald-300 font-mono">
                    {record.enrollmentNo}
                  </span>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
