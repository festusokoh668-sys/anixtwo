export interface ParsedSubtitleCue {
  start: number;
  end: number;
  text: string;
}

const TIMESTAMP_LINE_RE =
  /^\s*((?:\d{1,2}:)?\d{2}:\d{2}[.,]\d{1,3})\s*-->\s*((?:\d{1,2}:)?\d{2}:\d{2}[.,]\d{1,3})(?:\s+.*)?$/;

const BLOCK_SKIP_RE = /^(?:NOTE(?:\s|$)|STYLE\s*$|REGION\s*$)/i;

function parseTimestampToSeconds(raw: string): number {
  const normalized = raw.trim().replace(',', '.');
  const parts = normalized.split(':');
  if (parts.length === 2) {
    const mins = Number(parts[0]);
    const secs = Number(parts[1]);
    if (!Number.isFinite(mins) || !Number.isFinite(secs)) return NaN;
    return mins * 60 + secs;
  }
  if (parts.length === 3) {
    const hrs = Number(parts[0]);
    const mins = Number(parts[1]);
    const secs = Number(parts[2]);
    if (!Number.isFinite(hrs) || !Number.isFinite(mins) || !Number.isFinite(secs)) return NaN;
    return hrs * 3600 + mins * 60 + secs;
  }
  return NaN;
}

function formatVttTimestamp(raw: string): string {
  const normalized = raw.trim().replace(',', '.');
  const dotIdx = normalized.indexOf('.');
  if (dotIdx === -1) return normalized;
  const head = normalized.slice(0, dotIdx);
  const frac = normalized.slice(dotIdx + 1).slice(0, 3);
  const padded = frac.length === 3 ? frac : frac.length === 2 ? `${frac}0` : `${frac}00`;
  return `${head}.${padded}`;
}

export function cleanSubtitleCueText(raw: string): string {
  if (!raw) return '';
  return raw
    .replace(/\{\\[^}]*\}/g, '')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;|&apos;/gi, "'")
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .join('\n');
}

export function isSubtitleContent(text: string): boolean {
  if (!text) return false;
  const head = text.replace(/^\uFEFF/, '').trimStart().slice(0, 2048);
  if (/^WEBVTT(?:\s|$)/i.test(head)) return true;
  const lines = head.split(/\r?\n/);
  for (let i = 0; i < lines.length && i < 20; i += 1) {
    if (TIMESTAMP_LINE_RE.test(lines[i])) return true;
  }
  return false;
}

/**
 * Normalizes WebVTT, SRT, BOM-prefixed, or comma-timestamp subtitle payloads
 * into valid UTF-8 WebVTT text accepted by HTML5 <track> elements.
 */
export function normalizeSubtitleToWebVtt(raw: string): string {
  if (!raw) return '';
  const cleaned = raw.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
  if (!cleaned) return '';

  const lines = cleaned.split('\n');
  const out: string[] = [];
  let startIdx = 0;

  if (/^WEBVTT(?:\s|$)/i.test(lines[0])) {
    out.push(lines[0]);
    startIdx = 1;
  } else {
    out.push('WEBVTT');
    out.push('');
  }

  for (let i = startIdx; i < lines.length; i += 1) {
    const line = lines[i];
    const match = line.match(TIMESTAMP_LINE_RE);
    if (match) {
      // Drop standalone numeric SRT cue index immediately before a timestamp line
      if (out.length > 0 && /^\d+$/.test(out[out.length - 1].trim())) {
        out.pop();
      }
      const trailingMatch = line.match(
        /^\s*(?:\d{1,2}:)?\d{2}:\d{2}[.,]\d{1,3}\s*-->\s*(?:\d{1,2}:)?\d{2}:\d{2}[.,]\d{1,3}(\s+.*)?$/
      );
      const settings = trailingMatch && trailingMatch[1] ? trailingMatch[1] : '';
      out.push(`${formatVttTimestamp(match[1])} --> ${formatVttTimestamp(match[2])}${settings}`);
    } else {
      out.push(line);
    }
  }

  return `${out.join('\n').trim()}\n`;
}

/**
 * Parses WebVTT or SRT subtitle text into sorted cue objects for reliable
 * cross-browser rendering independent of native <track> cuechange quirks.
 */
export function parseSubtitleCues(raw: string): ParsedSubtitleCue[] {
  if (!raw) return [];
  const cleaned = raw.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  if (!cleaned.trim()) return [];

  const blocks = cleaned.split(/\n{2,}/);
  const cues: ParsedSubtitleCue[] = [];

  for (let b = 0; b < blocks.length; b += 1) {
    const block = blocks[b].trim();
    if (!block) continue;
    const lines = block.split('\n');
    if (BLOCK_SKIP_RE.test(lines[0])) continue;

    let tsLineIndex = -1;
    let tsMatch: RegExpMatchArray | null = null;
    for (let i = 0; i < lines.length; i += 1) {
      const m = lines[i].match(TIMESTAMP_LINE_RE);
      if (m) {
        tsLineIndex = i;
        tsMatch = m;
        break;
      }
    }
    if (tsLineIndex === -1 || !tsMatch) continue;

    const start = parseTimestampToSeconds(tsMatch[1]);
    const end = parseTimestampToSeconds(tsMatch[2]);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;

    const text = cleanSubtitleCueText(lines.slice(tsLineIndex + 1).join('\n'));
    if (!text) continue;

    cues.push({ start, end, text });
  }

  cues.sort((a, b) => a.start - b.start || a.end - b.end);
  return cues;
}

/**
 * Returns the combined active subtitle text for a given playback time in seconds.
 */
export function findActiveSubtitleCueText(
  cues: readonly ParsedSubtitleCue[],
  timeSeconds: number
): string {
  if (!cues.length || !Number.isFinite(timeSeconds) || timeSeconds < 0) return '';

  // Binary search for the first cue that could still overlap timeSeconds
  let lo = 0;
  let hi = cues.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (cues[mid].start <= timeSeconds) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }

  const lines: string[] = [];
  const seen = new Set<string>();
  const scanStart = Math.max(0, lo - 8);
  const scanEnd = Math.min(cues.length - 1, lo + 2);

  for (let i = scanStart; i <= scanEnd; i += 1) {
    const cue = cues[i];
    if (cue.start > timeSeconds) break;
    if (timeSeconds >= cue.start && timeSeconds <= cue.end && cue.text) {
      if (!seen.has(cue.text)) {
        seen.add(cue.text);
        lines.push(cue.text);
      }
    }
  }

  return lines.join('\n');
}

/**
 * Matches a preferred subtitle language against available track labels while
 * ignoring thumbnail sprite tracks and preferring full dialogue over forced tracks.
 */
export function matchSubtitleTrackIndex(
  tracks: ReadonlyArray<{ lang: string }>,
  wanted: 'off' | 'en' | 'ja' | 'es'
): number {
  if (wanted === 'off' || tracks.length === 0) return -1;

  const isThumbnail = (lang: string) => /thumbnail|sprite/i.test(lang);
  const matchers: Record<'en' | 'ja' | 'es', RegExp[]> = {
    en: [/full\s*subtitles/i, /\benglish\b/i, /\beng\b/i, /\ben[-_][a-z]{2}\b/i, /^en$/i],
    ja: [/\bjapanese\b/i, /\bjpn\b/i, /\bja[-_][a-z]{2}\b/i, /^ja$/i],
    es: [/\bspanish\b/i, /\bespa[nñ]ol\b/i, /\bspa\b/i, /\bes[-_][a-z]{2}\b/i, /^es$/i],
  };

  const patterns = matchers[wanted];
  for (let p = 0; p < patterns.length; p += 1) {
    const rx = patterns[p];
    const idx = tracks.findIndex(
      (t) => !isThumbnail(t.lang) && rx.test(t.lang) && !/forced|signs\s*&\s*songs/i.test(t.lang)
    );
    if (idx !== -1) return idx;
  }
  for (let p = 0; p < patterns.length; p += 1) {
    const rx = patterns[p];
    const idx = tracks.findIndex((t) => !isThumbnail(t.lang) && rx.test(t.lang));
    if (idx !== -1) return idx;
  }

  if (wanted === 'en') {
    const firstUsable = tracks.findIndex((t) => !isThumbnail(t.lang));
    return firstUsable;
  }
  return -1;
}
