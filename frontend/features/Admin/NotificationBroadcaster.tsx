import React from "react";
import { Megaphone, Send } from "lucide-react";

interface NotificationBroadcasterProps {
  broadcastSubject: string;
  setBroadcastSubject: (val: string) => void;
  broadcastBody: string;
  setBroadcastBody: (val: string) => void;
  broadcastTarget: string;
  setBroadcastTarget: (val: string) => void;
  broadcastChannels: { email: boolean; app: boolean; sms: boolean };
  setBroadcastChannels: (val: { email: boolean; app: boolean; sms: boolean }) => void;
  handleSendBroadcast: (e: React.FormEvent) => void;
  setActiveTab: (tab: string) => void;
}

export const NotificationBroadcaster: React.FC<NotificationBroadcasterProps> = ({
  broadcastSubject,
  setBroadcastSubject,
  broadcastBody,
  setBroadcastBody,
  broadcastChannels,
  setBroadcastChannels,
  handleSendBroadcast,
  setActiveTab,
}) => {
  return (
    <div className="glass-card-classic rounded-2xl p-6 space-y-4 shadow-lg">
      <div className="flex items-center space-x-3 border-b border-white/10 pb-4">
        <div className="w-9 h-9 rounded-xl bg-blue-500/15 border border-blue-500/30 flex items-center justify-center text-blue-400">
          <Megaphone className="w-4 h-4" />
        </div>
        <div>
          <h3 className="font-extrabold text-white text-base tracking-tight">Quick Broadcast</h3>
          <p className="text-[11px] text-zinc-400">Publish unit notices to enrolled cadets</p>
        </div>
      </div>

      <form onSubmit={handleSendBroadcast} className="space-y-3">
        <div>
          <label htmlFor="quick-broadcast-subject" className="sr-only">
            Notice subject
          </label>
          <input
            id="quick-broadcast-subject"
            type="text"
            placeholder="Notice subject (e.g., Sunday Drill Uniform)"
            value={broadcastSubject}
            onChange={(e) => setBroadcastSubject(e.target.value)}
            className="w-full glass-input rounded-xl px-3.5 py-2.5 text-xs font-medium"
            required
          />
        </div>
        <div>
          <label htmlFor="quick-broadcast-body" className="sr-only">
            Notice message
          </label>
          <textarea
            id="quick-broadcast-body"
            placeholder="Write the official notice message..."
            value={broadcastBody}
            onChange={(e) => setBroadcastBody(e.target.value)}
            className="w-full glass-input rounded-xl px-3.5 py-2.5 text-xs font-medium min-h-[96px] resize-y"
            required
          />
        </div>

        <div className="flex space-x-2" role="group" aria-label="Delivery channels">
          <button
            type="button"
            aria-pressed={broadcastChannels.app}
            onClick={() =>
              setBroadcastChannels({ ...broadcastChannels, app: !broadcastChannels.app })
            }
            className={`flex-1 py-2 rounded-xl text-[11px] font-semibold border transition-colors cursor-pointer ${
              broadcastChannels.app
                ? "bg-blue-600/25 text-blue-200 border-blue-500/50"
                : "glass-pill text-zinc-400 border-white/10 hover:text-white"
            }`}
          >
            In-App Notice
          </button>
          <button
            type="button"
            aria-pressed={broadcastChannels.email}
            onClick={() =>
              setBroadcastChannels({ ...broadcastChannels, email: !broadcastChannels.email })
            }
            className={`flex-1 py-2 rounded-xl text-[11px] font-semibold border transition-colors cursor-pointer ${
              broadcastChannels.email
                ? "bg-blue-600/25 text-blue-200 border-blue-500/50"
                : "glass-pill text-zinc-400 border-white/10 hover:text-white"
            }`}
          >
            Email Alert
          </button>
        </div>

        <button
          type="submit"
          className="w-full bg-blue-600 hover:bg-blue-500 text-white font-semibold py-2.5 rounded-xl text-xs transition-colors flex items-center justify-center space-x-2 cursor-pointer shadow-sm"
        >
          <Send className="w-3.5 h-3.5" />
          <span>Publish Notice</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab("broadcast")}
          className="w-full text-center text-[11px] font-semibold text-zinc-400 hover:text-blue-300 pt-1 cursor-pointer transition-colors"
        >
          Open Broadcast Studio & History →
        </button>
      </form>
    </div>
  );
};
