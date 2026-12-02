import type { PartyChatMessage } from '../types/anime';

const PARTY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function generatePartyCode(length = 6): string {
  let code = '';
  for (let i = 0; i < length; i += 1) {
    const idx = Math.floor(Math.random() * PARTY_ALPHABET.length);
    code += PARTY_ALPHABET[idx];
  }
  return code;
}

/**
 * Extracts and normalizes a party room code from raw text or a full invite URL.
 * Returns null if the resulting code does not match allowed room syntax.
 */
export function normalizePartyCode(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  let candidate = trimmed;
  if (trimmed.includes('party=')) {
    try {
      const url = new URL(trimmed, 'http://localhost');
      const param = url.searchParams.get('party');
      if (param) candidate = param;
    } catch {
      // Fallback regex if malformed URL
      const match = trimmed.match(/party=([a-zA-Z0-9_-]+)/);
      if (match) candidate = match[1];
    }
  }

  const cleaned = candidate.replace(/^#/, '').trim().toUpperCase();
  if (!/^[A-Z0-9_-]{4,16}$/.test(cleaned)) {
    return null;
  }
  return cleaned;
}

export function sanitizeDisplayName(raw: string | undefined | null): string {
  const cleaned = (raw ?? '').replace(/[\u0000-\u001F\u007F]/g, '').trim();
  if (!cleaned) return 'Guest Viewer';
  return cleaned.slice(0, 60);
}

export function sanitizeChatText(raw: string): string {
  return raw.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim().slice(0, 400);
}

export function computeProjectedTime(params: {
  positionSeconds: number;
  isPlaying: boolean;
  playbackRate: number;
  updatedAt: number;
  now?: number;
}): number {
  const base = Number.isFinite(params.positionSeconds) ? Math.max(0, params.positionSeconds) : 0;
  if (!params.isPlaying) return base;

  const rate =
    Number.isFinite(params.playbackRate) && params.playbackRate > 0 ? params.playbackRate : 1;
  const now = params.now ?? Date.now();
  const elapsedSec = Math.max(0, (now - params.updatedAt) / 1000);
  // Cap runaway projection across extreme stale clocks to 24h
  return Math.min(86400, base + elapsedSec * rate);
}

export function shouldCorrectDrift(
  localTime: number,
  projectedTime: number,
  thresholdSeconds = 1.25
): boolean {
  if (!Number.isFinite(localTime) || !Number.isFinite(projectedTime)) return false;
  return Math.abs(localTime - projectedTime) > thresholdSeconds;
}

export function appendMessageIdempotent(
  existing: PartyChatMessage[],
  incoming: PartyChatMessage,
  maxMessages = 150
): PartyChatMessage[] {
  if (existing.some((m) => m.id === incoming.id)) {
    return existing;
  }
  const next = [...existing, incoming];
  if (next.length > maxMessages) {
    return next.slice(next.length - maxMessages);
  }
  return next;
}
