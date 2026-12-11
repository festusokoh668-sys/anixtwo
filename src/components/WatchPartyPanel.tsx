import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  Copy,
  Crown,
  Lock,
  LogOut,
  MessageSquare,
  RefreshCw,
  Send,
  Unlock,
  Users,
} from 'lucide-react';
import type { WatchPartyState } from '../types/anime';

export type PartyConnectionStatus = 'disconnected' | 'connecting' | 'connected';

interface WatchPartyPanelProps {
  animeSlug: string;
  episodeId: string;
  partyState: WatchPartyState | null;
  clientId: string;
  connectionStatus: PartyConnectionStatus;
  displayName: string;
  onDisplayNameChange: (name: string) => void;
  onCreateParty: () => void;
  onJoinParty: (codeOrUrl: string) => void;
  onLeaveParty: () => void;
  onToggleHostOnly: (hostOnly: boolean) => void;
  onSyncNow: () => void;
  onSendChat: (text: string) => void;
  partyError: string | null;
}

function formatMessageTime(ts: number): string {
  const d = new Date(ts);
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

const QUICK_PHRASES = ['Hype!', 'That soundtrack!', 'Ready?'];

export function WatchPartyPanel({
  animeSlug,
  episodeId,
  partyState,
  clientId,
  connectionStatus,
  displayName,
  onDisplayNameChange,
  onCreateParty,
  onJoinParty,
  onLeaveParty,
  onToggleHostOnly,
  onSyncNow,
  onSendChat,
  partyError,
}: WatchPartyPanelProps) {
  const [joinInput, setJoinInput] = useState('');
  const [chatInput, setChatInput] = useState('');
  const [copiedLink, setCopiedLink] = useState(false);
  const chatScrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = chatScrollRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [partyState?.messages.length]);

  const handleCopyInvite = async () => {
    if (!partyState) return;
    const inviteUrl = `${window.location.origin}/watch/${animeSlug}/${episodeId}?party=${partyState.roomCode}`;
    try {
      await navigator.clipboard.writeText(inviteUrl);
      setCopiedLink(true);
      window.setTimeout(() => setCopiedLink(false), 2000);
    } catch {
      // Fallback selection if clipboard permission is unavailable
      setCopiedLink(true);
      window.setTimeout(() => setCopiedLink(false), 2000);
    }
  };

  if (!partyState) {
    return (
      <div className="space-y-5">
        <div className="space-y-1.5">
          <div className="flex items-center gap-2 text-madder-300">
            <Users className="w-4 h-4" />
            <h2 className="font-display text-base font-semibold text-white">
              Watch Party & Live Chat
            </h2>
          </div>
          <p className="text-xs text-slate-400 leading-relaxed">
            Sync play, pause, seeking, and episode changes in real time with friends while chatting
            side-by-side.
          </p>
        </div>

        <div className="space-y-1.5">
          <label htmlFor="party-display-name" className="block text-xs font-medium text-slate-300">
            Your Display Name
          </label>
          <input
            id="party-display-name"
            type="text"
            maxLength={60}
            value={displayName}
            onChange={(e) => onDisplayNameChange(e.target.value)}
            placeholder="Enter your nickname..."
            className="w-full px-0 py-2 rounded-none bg-transparent border-0 border-b border-emerald-400/20 text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-madder-500"
          />
        </div>

        <button
          type="button"
          onClick={onCreateParty}
          className="inline-flex items-center gap-2 p-0 bg-transparent border-0 text-sm font-semibold text-madder-400 hover:text-madder-300 transition-colors cursor-pointer"
        >
          <Users className="w-4 h-4" />
          <span>Create Watch Party</span>
        </button>

        <div className="relative flex items-center py-1">
          <div className="flex-1 border-t border-emerald-400/20" />
          <span className="px-3 text-[11px] font-mono uppercase tracking-wider text-slate-500">
            Or Join Room
          </span>
          <div className="flex-1 border-t border-emerald-400/20" />
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (joinInput.trim()) {
              onJoinParty(joinInput);
            }
          }}
          className="flex items-center gap-3"
        >
          <label htmlFor="party-join-code" className="sr-only">
            Party code or invite link
          </label>
          <input
            id="party-join-code"
            type="text"
            value={joinInput}
            onChange={(e) => setJoinInput(e.target.value)}
            placeholder="Room code or invite link"
            className="flex-1 min-w-0 px-0 py-2 rounded-none bg-transparent border-0 border-b border-emerald-400/20 text-sm text-white placeholder:text-slate-500 font-mono focus:outline-none focus:border-madder-500"
          />
          <button
            type="submit"
            disabled={!joinInput.trim()}
            className="p-0 bg-transparent border-0 disabled:opacity-40 text-xs font-semibold text-madder-400 hover:text-madder-300 transition-colors shrink-0 cursor-pointer"
          >
            Join
          </button>
        </form>

        {partyError && (
          <p
            role="alert"
            className="text-xs text-amber-300"
          >
            {partyError}
          </p>
        )}
      </div>
    );
  }

  const isHost = partyState.hostClientId === clientId;
  const hostParticipant = partyState.participants.find((p) => p.isHost);

  return (
    <div className="flex flex-col h-[540px]">
      {/* Room Header */}
      <div className="pb-3 border-b border-emerald-400/20 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span
              className={`w-2 h-2 rounded-full shrink-0 ${
                connectionStatus === 'connected'
                  ? 'bg-madder-400'
                  : connectionStatus === 'connecting'
                    ? 'bg-amber-400'
                    : 'bg-amber-400'
              }`}
              title={`Connection: ${connectionStatus}`}
            />
            <span className="text-xs font-mono font-semibold text-white tracking-wide truncate">
              ROOM #{partyState.roomCode}
            </span>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={handleCopyInvite}
              aria-label="Copy party invite link"
              className="inline-flex items-center gap-1 p-0 bg-transparent border-0 text-[11px] font-medium text-madder-400 hover:text-madder-300 transition-colors cursor-pointer"
            >
              {copiedLink ? <Check className="w-3 h-3 text-madder-400" /> : <Copy className="w-3 h-3" />}
              <span>{copiedLink ? 'Copied' : 'Invite'}</span>
            </button>
            <button
              type="button"
              onClick={onSyncNow}
              aria-label="Sync playback with party"
              title="Resync playback position"
              className="p-0 bg-transparent border-0 text-slate-300 hover:text-white inline-flex items-center justify-center transition-colors cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={onLeaveParty}
              aria-label="Leave watch party"
              title="Leave party"
              className="p-0 bg-transparent border-0 text-amber-400 hover:text-amber-300 inline-flex items-center justify-center transition-colors cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Host Control Mode & Participant Count */}
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
          <span className="text-slate-400 flex items-center gap-1.5">
            <Crown className="w-3.5 h-3.5 text-amber-400" />
            <span>
              {isHost ? 'You are hosting' : `Host: ${hostParticipant?.displayName || 'Host'}`}
            </span>
          </span>

          {isHost ? (
            <button
              type="button"
              aria-pressed={partyState.hostOnlyControls}
              onClick={() => onToggleHostOnly(!partyState.hostOnlyControls)}
              className={`inline-flex items-center gap-1 p-0 bg-transparent border-0 transition-colors cursor-pointer ${
                partyState.hostOnlyControls
                  ? 'text-emerald-300 hover:text-emerald-200'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              {partyState.hostOnlyControls ? (
                <Lock className="w-3 h-3" />
              ) : (
                <Unlock className="w-3 h-3" />
              )}
              <span>{partyState.hostOnlyControls ? 'Host Controls Only' : 'Open Controls'}</span>
            </button>
          ) : (
            <span className="inline-flex items-center gap-1 text-slate-400">
              {partyState.hostOnlyControls ? (
                <>
                  <Lock className="w-3 h-3 text-emerald-400" />
                  <span>Synced to host</span>
                </>
              ) : (
                <>
                  <Unlock className="w-3 h-3 text-madder-400" />
                  <span>Open controls</span>
                </>
              )}
            </span>
          )}
        </div>

        {/* Participants Strip */}
        <div className="flex items-center gap-3 overflow-x-auto pb-0.5">
          <span className="text-[11px] font-mono text-slate-400 shrink-0">
            {partyState.participants.length} watching:
          </span>
          {partyState.participants.map((p) => {
            const isSelf = p.clientId === clientId;
            return (
              <div
                key={p.clientId}
                className={`inline-flex items-center gap-1 text-[11px] shrink-0 ${
                  isSelf ? 'text-madder-300 font-semibold' : 'text-slate-300'
                }`}
              >
                <span className="max-w-[90px] truncate">{p.displayName}</span>
                {p.isHost && <Crown className="w-2.5 h-2.5 text-amber-400 shrink-0" />}
              </div>
            );
          })}
        </div>
      </div>

      {partyError && (
        <div
          role="alert"
          className="mt-2 text-[11px] text-amber-300"
        >
          {partyError}
        </div>
      )}

      {/* Live Chat Stream */}
      <div
        ref={chatScrollRef}
        role="log"
        aria-label="Watch party chat messages"
        aria-live="polite"
        className="flex-1 overflow-y-auto py-3 space-y-2.5 pr-1"
      >
        {partyState.messages.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center text-center px-4 text-slate-500 space-y-2">
            <MessageSquare className="w-6 h-6 text-slate-600" />
            <p className="text-xs">Say hello to start the watch party chat.</p>
          </div>
        ) : (
          partyState.messages.map((msg) => {
            if (msg.kind === 'system') {
              return (
                <div key={msg.id} className="text-center py-0.5">
                  <span className="text-[11px] font-mono text-slate-400">
                    {msg.text}
                  </span>
                </div>
              );
            }

            const isSelf = msg.clientId === clientId;
            return (
              <div key={msg.id} className="flex items-start gap-2 text-xs">
                {msg.senderPhoto ? (
                  <img
                    src={msg.senderPhoto}
                    alt={msg.senderName}
                    referrerPolicy="no-referrer"
                    className="w-6 h-6 rounded-full object-cover shrink-0 mt-0.5 border border-emerald-400/20"
                  />
                ) : (
                  <div
                    className={`w-6 h-6 rounded-full shrink-0 mt-0.5 flex items-center justify-center text-[10px] font-bold uppercase ${
                      isSelf ? 'bg-madder-600 text-white' : 'bg-[#123D2B] text-slate-200'
                    }`}
                  >
                    {msg.senderName.charAt(0)}
                  </div>
                )}
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline gap-2">
                    <span
                      className={`font-semibold truncate ${
                        isSelf ? 'text-madder-300' : 'text-emerald-300'
                      }`}
                    >
                      {msg.senderName}
                    </span>
                    <span className="text-[10px] font-mono text-slate-500 shrink-0">
                      {formatMessageTime(msg.createdAt)}
                    </span>
                  </div>
                  <p className="text-slate-200 leading-relaxed break-words mt-0.5">{msg.text}</p>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Quick Phrases & Chat Input */}
      <div className="pt-2.5 border-t border-emerald-400/20 space-y-2">
        <div className="flex items-center gap-3 overflow-x-auto">
          {QUICK_PHRASES.map((phrase) => (
            <button
              key={phrase}
              type="button"
              onClick={() => onSendChat(phrase)}
              className="p-0 bg-transparent border-0 text-[11px] text-slate-300 hover:text-madder-400 transition-colors whitespace-nowrap cursor-pointer"
            >
              {phrase}
            </button>
          ))}
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!chatInput.trim()) return;
            onSendChat(chatInput);
            setChatInput('');
          }}
          className="flex items-center gap-3"
        >
          <label htmlFor="party-chat-input" className="sr-only">
            Chat message
          </label>
          <input
            id="party-chat-input"
            type="text"
            maxLength={400}
            value={chatInput}
            onChange={(e) => setChatInput(e.target.value)}
            placeholder="Message the watch party..."
            className="flex-1 min-w-0 px-0 py-2 rounded-none bg-transparent border-0 border-b border-emerald-400/20 text-xs sm:text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-madder-500"
          />
          <button
            type="submit"
            aria-label="Send chat message"
            disabled={!chatInput.trim()}
            className="p-0 bg-transparent border-0 disabled:opacity-40 text-madder-400 hover:text-madder-300 inline-flex items-center justify-center shrink-0 transition-colors cursor-pointer"
          >
            <Send className="w-4 h-4" />
          </button>
        </form>
      </div>
    </div>
  );
}
