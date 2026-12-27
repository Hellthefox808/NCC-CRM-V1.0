import React, { useState } from "react";
import {
  Globe,
  Network,
  Search,
  Bug,
  ShieldCheck,
  Activity,
  Server,
  Lock,
  Radio,
  FileCode2,
  AlertCircle,
  ChevronRight,
  Radar,
  Terminal,
} from "lucide-react";

export function AttackSurfaceManager() {
  const [activeStage, setActiveStage] = useState<string>("discovery");

  const STAGES = [
    {
      id: "scope",
      number: "01",
      title: "Target Scope Definition",
      icon: Globe,
      color: "text-blue-400",
      description: "Primary perimeter & asset scope boundaries for SBU NCC infrastructure.",
      tools: ["sbu.ac.in", "ncc.sbu.ac.in", "api.sbu-ncc.in", "Cloudflare CDN Edge"],
    },
    {
      id: "discovery",
      number: "02",
      title: "Asset Discovery",
      icon: Radar,
      color: "text-cyan-400",
      description: "Passive & active internet-wide asset discovery engines.",
      tools: ["Shodan", "Censys", "Netlas", "BinaryEdge", "ONYPHE", "ZoomEye", "IVRE"],
    },
    {
      id: "mapping",
      number: "03",
      title: "Relationship Mapping",
      icon: Network,
      color: "text-indigo-400",
      description: "Infrastructure topology, certificate chains & ASN correlation.",
      tools: [
        "DNS Topology",
        "WHOIS Guard",
        "SSL/TLS Certs",
        "ASN Mapping",
        "IP History",
        "Correlation Engine",
      ],
    },
    {
      id: "threat-intel",
      number: "04",
      title: "Threat Intelligence",
      icon: Radio,
      color: "text-amber-400",
      description: "Real-time threat feeds, honeypot telemetry & IP reputation.",
      tools: ["GreyNoise", "Pulsedive", "LeakIX", "FOFA", "SOCRadar", "URLScan.io"],
    },
    {
      id: "osint",
      number: "05",
      title: "OSINT Reconnaissance",
      icon: Search,
      color: "text-emerald-400",
      description: "Public intelligence, certificate transparency & footprinting.",
      tools: ["Intelligence X", "Hunter.io", "crt.sh", "WiGLE", "Google Dorks"],
    },
    {
      id: "code-intel",
      number: "06",
      title: "Code Intelligence",
      icon: FileCode2,
      color: "text-purple-400",
      description: "Source code leak detection, public API key & secret scanning.",
      tools: ["grep.app", "Searchcode", "PublicWWW", "GitGuardian Engine"],
    },
    {
      id: "vuln-intel",
      number: "07",
      title: "Vulnerability Intelligence",
      icon: Bug,
      color: "text-rose-400",
      description: "NVD CVE database, EPSS exploit prediction & CWE mapping.",
      tools: ["Vulners Engine", "NVD Database", "MITRE CVE", "EPSS Scoring", "CWE Taxonomy"],
    },
    {
      id: "defense",
      number: "08",
      title: "Defensive Decision Making",
      icon: ShieldCheck,
      color: "text-emerald-500",
      description: "Exposure assessment, risk prioritization & automated response.",
      tools: [
        "Exposure Analysis",
        "Risk Prioritization",
        "Incident Response",
        "Threat Hunting",
        "ASM Ops",
      ],
    },
  ];

  const EXPOSURE_METRICS = [
    { label: "Monitored Subdomains", value: "Not connected", status: "Unconfigured", icon: Globe },
    { label: "SSL/TLS Cert Monitor", value: "Not connected", status: "Unconfigured", icon: Lock },
    { label: "Open Port Telemetry", value: "Not connected", status: "Unconfigured", icon: Server },
    {
      label: "EPSS / CVE Feed",
      value: "Not connected",
      status: "Unconfigured",
      icon: Activity,
    },
  ];

  return (
    <div className="space-y-6">
      {/* Top Header Card */}
      <div className="glass-card-classic rounded-2xl p-6 text-white shadow-lg relative overflow-hidden">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 relative z-10">
          <div className="space-y-2">
            <div className="flex items-center space-x-3">
              <div className="p-2.5 rounded-xl bg-blue-500/12 border border-blue-500/30 text-blue-400">
                <Radar className="w-5 h-5" />
              </div>
              <div>
                <h2 className="text-lg sm:text-xl font-extrabold tracking-tight text-white">
                  Attack Surface Reference Blueprint
                </h2>
                <p className="text-xs text-zinc-400">
                  Planned reconnaissance stages for SBU NCC infrastructure (no external scanner
                  attached)
                </p>
              </div>
            </div>
            <div className="inline-flex items-center space-x-2 text-xs font-semibold text-amber-200 bg-amber-500/12 border border-amber-500/30 px-3 py-1 rounded-full w-fit">
              <AlertCircle className="w-3.5 h-3.5 shrink-0" />
              <span>External telemetry not connected — reference view only</span>
            </div>
          </div>

          <button
            type="button"
            disabled
            title="Connect an external ASM scanner backend before running live scans"
            className="bg-zinc-700/60 text-zinc-300 border border-white/10 font-semibold px-4 py-2.5 rounded-xl text-xs flex items-center space-x-2 cursor-not-allowed shrink-0"
          >
            <Radar className="w-4 h-4" />
            <span>Live Scan Unavailable</span>
          </button>
        </div>

        {/* Telemetry Integration Status Grid */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4 mt-6">
          {EXPOSURE_METRICS.map((metric, idx) => {
            const Icon = metric.icon;
            return (
              <div
                key={idx}
                className="bg-white/5 border border-white/10 rounded-xl p-3.5 space-y-1"
              >
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-semibold text-zinc-400">{metric.label}</span>
                  <Icon className="w-4 h-4 text-zinc-400" />
                </div>
                <p className="text-sm font-bold text-zinc-200">{metric.value}</p>
                <span className="text-[10px] font-bold text-amber-300 uppercase tracking-wider">
                  {metric.status}
                </span>
              </div>
            );
          })}
        </div>
      </div>

      {/* Interactive 8-Stage Architecture Flow Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Stage List Sidebar */}
        <div className="lg:col-span-5 space-y-2">
          <h3 className="text-xs font-bold text-zinc-400 uppercase tracking-wider px-1">
            Planned Pipeline Stages
          </h3>

          <div className="space-y-2">
            {STAGES.map((stage) => {
              const Icon = stage.icon;
              const isSelected = activeStage === stage.id;
              return (
                <button
                  type="button"
                  key={stage.id}
                  onClick={() => setActiveStage(stage.id)}
                  className={`w-full flex items-center justify-between p-3.5 rounded-xl border text-left transition-colors cursor-pointer ${
                    isSelected
                      ? "glass-panel-elevated border-blue-500/60 shadow-sm text-white"
                      : "glass-card-classic text-zinc-300 hover:border-white/20 hover:text-white"
                  }`}
                >
                  <div className="flex items-center space-x-3">
                    <span className="text-xs font-mono font-bold text-zinc-400 w-5">
                      {stage.number}
                    </span>
                    <div
                      className={`p-2 rounded-lg ${isSelected ? "bg-blue-500/20 text-blue-400 border border-blue-500/30" : "bg-white/5 text-zinc-400 border border-white/10"}`}
                    >
                      <Icon className="w-4 h-4" />
                    </div>
                    <div>
                      <p className="text-xs font-bold">{stage.title}</p>
                      <p className="text-[11px] text-zinc-400 truncate max-w-[200px]">
                        {stage.description}
                      </p>
                    </div>
                  </div>
                  <ChevronRight
                    className={`w-4 h-4 transition-transform ${isSelected ? "text-blue-400 rotate-90" : "text-zinc-400"}`}
                  />
                </button>
              );
            })}
          </div>
        </div>

        {/* Selected Stage Detail Panel */}
        <div className="lg:col-span-7">
          {(() => {
            const current = STAGES.find((s) => s.id === activeStage) || STAGES[0];
            const Icon = current.icon;

            return (
              <div className="glass-card-classic rounded-2xl p-6 text-white space-y-6 shadow-lg h-full flex flex-col justify-between">
                <div>
                  <div className="flex items-center justify-between border-b border-white/10 pb-4 mb-4">
                    <div className="flex items-center space-x-3">
                      <div className="p-3 rounded-xl bg-blue-500/12 border border-blue-500/30 text-blue-400">
                        <Icon className="w-6 h-6" />
                      </div>
                      <div>
                        <span className="text-[10px] font-bold uppercase text-blue-400 tracking-wider">
                          Stage {current.number} Blueprint
                        </span>
                        <h4 className="text-base font-extrabold text-white">{current.title}</h4>
                      </div>
                    </div>
                    <span className="glass-badge-amber text-[10px] font-bold px-3 py-1 rounded-full">
                      Not Connected
                    </span>
                  </div>

                  <p className="text-xs text-zinc-300 leading-relaxed mb-6">
                    {current.description} Connect verified scanners and run authorization checks
                    before enabling automated telemetry in this panel.
                  </p>

                  <h5 className="text-xs font-bold uppercase tracking-wider text-zinc-400 mb-3">
                    Candidate Tools & Reference Sources
                  </h5>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {current.tools.map((tool, i) => (
                      <div
                        key={i}
                        className="bg-white/5 border border-white/10 rounded-xl p-3 flex items-center justify-between"
                      >
                        <span className="text-xs font-semibold text-zinc-200">{tool}</span>
                        <span className="text-[10px] font-semibold text-zinc-400">Reference</span>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="border-t border-white/10 pt-4 flex items-center justify-between text-xs text-zinc-400">
                  <div className="flex items-center space-x-2">
                    <Terminal className="w-4 h-4 text-zinc-400" />
                    <span>No scheduled scan job configured</span>
                  </div>
                  <span className="font-mono text-[11px] text-amber-300">STATUS: STANDBY</span>
                </div>
              </div>
            );
          })()}
        </div>
      </div>
    </div>
  );
}
