import React from "react";
import {
  Users,
  ShieldCheck,
  UserCheck,
  AlertCircle,
  Megaphone,
  UserPlus,
  Activity,
  Shield,
} from "lucide-react";
import { CadetRecord } from "@/types";

interface StatsOverviewProps {
  enrollments: CadetRecord[];
  setActiveTab: (tab: string) => void;
  metricsData?: {
    activeEventsCount?: number;
    notificationsCount?: number;
    uptimeSeconds?: number;
  };
}

export const StatsOverview: React.FC<StatsOverviewProps> = ({
  enrollments,
  setActiveTab,
  metricsData,
}) => {
  const totalApps = enrollments.length;
  const sdCount = enrollments.filter((e) => e.gender === "SD").length;
  const swCount = enrollments.filter((e) => e.gender === "SW").length;
  const enrolledCount = enrollments.filter(
    (e) => e.status === "Enrolled" || e.status === "Selected",
  ).length;
  const pendingCount = enrollments.filter(
    (e) => e.status === "Submitted" || e.status === "Physical Scheduled",
  ).length;
  const verifiedRate = totalApps > 0 ? Math.round((enrolledCount / totalApps) * 100) : 0;

  return (
    <div className="space-y-6">
      {/* Regimental Command Banner */}
      <div className="relative overflow-hidden rounded-2xl glass-card-classic shadow-lg p-6 sm:p-7">
        {/* NCC Tri-Color Regimental Ribbon */}
        <div className="absolute top-0 left-0 right-0 h-1 glass-tricolor-ribbon" />

        {/* Restrained atmospheric tint */}
        <div className="absolute -top-16 right-0 w-72 h-72 bg-blue-600/8 rounded-full blur-3xl pointer-events-none" />

        <div className="relative z-10 flex flex-col md:flex-row md:items-center justify-between gap-5">
          <div className="space-y-2 max-w-2xl">
            <div className="inline-flex flex-wrap items-center gap-x-2 gap-y-0.5 glass-pill px-3 py-1 rounded-full text-[11px] font-bold uppercase tracking-wider text-blue-200 border border-white/15">
              <Shield className="w-3.5 h-3.5 text-blue-400 shrink-0" />
              <span>19 JHR BN NCC</span>
              <span className="text-zinc-500" aria-hidden="true">
                •
              </span>
              <span className="text-amber-300 font-extrabold whitespace-nowrap">ANO HQ</span>
            </div>

            <h2 className="text-2xl sm:text-3xl font-extrabold text-white tracking-tight leading-tight">
              Officer Command & Nominal Roll
            </h2>

            <p className="text-xs sm:text-sm text-zinc-300 leading-relaxed">
              Manage enrollment applications, parade attendance, leave requests, and unit notices
              from one console.
            </p>
          </div>

          {/* Quick Action Buttons */}
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setActiveTab("broadcast")}
              className="bg-blue-600 hover:bg-blue-500 text-white font-semibold px-4 py-2.5 rounded-xl text-xs flex items-center space-x-2 shadow-sm transition-colors cursor-pointer border border-blue-400/30"
            >
              <Megaphone className="w-4 h-4" />
              <span>New Broadcast</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("attendance")}
              className="glass-pill hover:bg-white/12 text-zinc-100 font-semibold px-4 py-2.5 rounded-xl text-xs flex items-center space-x-2 transition-colors cursor-pointer border border-white/15"
            >
              <UserCheck className="w-4 h-4 text-emerald-400" />
              <span>Muster Roll</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("cadets")}
              className="glass-pill hover:bg-white/12 text-zinc-100 font-semibold px-4 py-2.5 rounded-xl text-xs flex items-center space-x-2 transition-colors cursor-pointer border border-white/15"
            >
              <UserPlus className="w-4 h-4 text-amber-400" />
              <span>Cadet Roster</span>
            </button>
          </div>
        </div>
      </div>

      {/* Key Unit Metrics */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {/* Tile 1: Total Applications */}
        <div className="glass-card-classic glass-card-hover rounded-2xl p-5 space-y-2.5">
          <div className="flex items-center justify-between text-zinc-400 text-[11px] font-bold uppercase tracking-wider">
            <span>Total Applications</span>
            <div className="p-2 rounded-xl bg-blue-500/12 border border-blue-500/20 text-blue-400">
              <Users className="w-4 h-4" />
            </div>
          </div>
          <div className="flex items-baseline space-x-2">
            <span className="numeric text-3xl font-extrabold text-white tracking-tight">
              {totalApps}
            </span>
            <span className="text-[11px] text-zinc-400 font-medium">Loaded</span>
          </div>
          <p className="text-[11px] text-zinc-400 font-medium">
            SD: <span className="numeric text-zinc-200 font-semibold">{sdCount}</span> • SW:{" "}
            <span className="numeric text-zinc-200 font-semibold">{swCount}</span>
          </p>
        </div>

        {/* Tile 2: Enrolled Cadets */}
        <div className="glass-card-classic glass-card-hover rounded-2xl p-5 space-y-2.5">
          <div className="flex items-center justify-between text-zinc-400 text-[11px] font-bold uppercase tracking-wider">
            <span>Selected & Enrolled</span>
            <div className="p-2 rounded-xl bg-emerald-500/12 border border-emerald-500/20 text-emerald-400">
              <ShieldCheck className="w-4 h-4" />
            </div>
          </div>
          <div className="flex items-baseline space-x-2">
            <span className="numeric text-3xl font-extrabold text-emerald-400 tracking-tight">
              {enrolledCount}
            </span>
            <span className="text-[11px] text-zinc-400 font-medium">Applications</span>
          </div>
          <p className="text-[11px] text-zinc-400 font-medium">
            Selection rate:{" "}
            <span className="numeric text-emerald-300 font-semibold">{verifiedRate}%</span>
          </p>
        </div>

        {/* Tile 3: Unit Activities & Parades */}
        <div className="glass-card-classic glass-card-hover rounded-2xl p-5 space-y-2.5">
          <div className="flex items-center justify-between text-zinc-400 text-[11px] font-bold uppercase tracking-wider">
            <span>Scheduled Events</span>
            <div className="p-2 rounded-xl bg-sky-500/12 border border-sky-500/20 text-sky-400">
              <Activity className="w-4 h-4" />
            </div>
          </div>
          <div className="flex items-baseline space-x-2">
            <span className="numeric text-3xl font-extrabold text-sky-300 tracking-tight">
              {typeof metricsData?.activeEventsCount === "number"
                ? metricsData.activeEventsCount
                : "—"}
            </span>
            <span className="text-[11px] text-zinc-400 font-medium">
              {typeof metricsData?.activeEventsCount === "number" ? "Active" : "Not loaded"}
            </span>
          </div>
          <p className="text-[11px] text-zinc-400 font-medium">Parades, drills & camp calendar</p>
        </div>

        {/* Tile 4: Pending Processing */}
        <div className="glass-card-classic glass-card-hover rounded-2xl p-5 space-y-2.5">
          <div className="flex items-center justify-between text-zinc-400 text-[11px] font-bold uppercase tracking-wider">
            <span>Pending Scrutiny</span>
            <div className="p-2 rounded-xl bg-amber-500/12 border border-amber-500/20 text-amber-400">
              <AlertCircle className="w-4 h-4" />
            </div>
          </div>
          <div className="flex items-baseline space-x-2">
            <span className="numeric text-3xl font-extrabold text-amber-400 tracking-tight">
              {pendingCount}
            </span>
            <span className="text-[11px] text-amber-300/90 font-semibold">Needs Review</span>
          </div>
          <p className="text-[11px] text-zinc-400 font-medium">
            Submitted & physical test scheduled
          </p>
        </div>
      </div>
    </div>
  );
};
