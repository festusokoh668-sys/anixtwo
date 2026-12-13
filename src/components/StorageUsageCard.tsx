import React, { useMemo, useState } from 'react';
import { BookOpen, BookText, Film, HardDrive, Loader2, Trash2 } from 'lucide-react';
import type { OfflineStorageSummary } from '../lib/offlineStorage';
import { buildOfflineStorageUsageBreakdown } from '../utils/offlineDownloadResumeLogic';
import { formatOfflineBytes } from '../utils/offlineManifestLogic';
import { formatMbSize } from '../utils/batchDownloadLogic';

interface StorageUsageCardProps {
  storageSummary: OfflineStorageSummary;
  activeDownloadsCount?: number;
  onClearAllCachedMedia: () => Promise<void>;
  onOpenDownloads: () => void;
}

const SEGMENT_BAR_CLASSES: Record<'episodes' | 'manga' | 'novels', string> = {
  episodes: 'bg-madder-500',
  manga: 'bg-emerald-400',
  novels: 'bg-amber-400',
};

const SEGMENT_DOT_CLASSES: Record<'episodes' | 'manga' | 'novels', string> = {
  episodes: 'bg-madder-500',
  manga: 'bg-emerald-400',
  novels: 'bg-amber-400',
};

export function StorageUsageCard({
  storageSummary,
  activeDownloadsCount = 0,
  onClearAllCachedMedia,
  onOpenDownloads,
}: StorageUsageCardProps) {
  const [confirmClear, setConfirmClear] = useState(false);
  const [clearing, setClearing] = useState(false);

  const breakdown = useMemo(
    () => buildOfflineStorageUsageBreakdown(storageSummary),
    [storageSummary]
  );

  const canClearCache = breakdown.hasCachedMedia || activeDownloadsCount > 0;

  const handleConfirmClear = async () => {
    setClearing(true);
    try {
      await onClearAllCachedMedia();
      setConfirmClear(false);
    } finally {
      setClearing(false);
    }
  };

  return (
    <section
      id="storage-usage-settings"
      aria-labelledby="storage-usage-heading"
      className="border-y border-emerald-400/15 py-5 space-y-5 text-left"
    >
      {/* Header & Total Space Consumed */}
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
        <div className="flex items-start gap-3 min-w-0">
          <HardDrive className="w-5 h-5 text-emerald-400 shrink-0 mt-1" />
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3
                id="storage-usage-heading"
                className="font-display text-base sm:text-lg font-bold text-white"
              >
                Storage Usage
              </h3>
              <span className="text-[11px] font-mono text-slate-400">
                {breakdown.totalItemsCount} saved
                {activeDownloadsCount > 0 ? ` · ${activeDownloadsCount} active` : ''}
              </span>
            </div>
          </div>
        </div>

        <div className="sm:text-right shrink-0">
          <p
            data-testid="storage-usage-total-bytes"
            className="font-display text-2xl sm:text-3xl font-extrabold text-white tabular-nums leading-tight"
          >
            {formatOfflineBytes(breakdown.totalOfflineBytes)}
          </p>
          <p className="text-[11px] font-mono text-emerald-300 tabular-nums mt-0.5">
            {breakdown.totalOfflineBytes > 0
              ? formatMbSize(breakdown.totalOfflineBytes)
              : '0 MB'}
            {breakdown.partialOfflineBytes > 0
              ? ` (${formatOfflineBytes(breakdown.partialOfflineBytes)} active)`
              : ''}
            {breakdown.offlineShareOfQuotaPercent !== null && breakdown.deviceQuotaBytes
              ? ` · ${breakdown.offlineShareOfQuotaPercent}% of ${formatOfflineBytes(breakdown.deviceQuotaBytes)}`
              : ''}
          </p>
        </div>
      </div>

      {/* Segmented Usage Bar */}
      <div className="space-y-2">
        <div
          className="h-2 w-full rounded-full bg-white/10 overflow-hidden flex"
          role="img"
          aria-label={`Offline storage usage breakdown: ${formatOfflineBytes(breakdown.totalOfflineBytes)} total`}
        >
          {breakdown.totalOfflineBytes > 0 ? (
            breakdown.segments.map((seg) =>
              seg.sharePercent > 0 ? (
                <div
                  key={seg.key}
                  className={`h-full ${SEGMENT_BAR_CLASSES[seg.key]} transition-all duration-500`}
                  style={{ width: `${seg.sharePercent}%` }}
                  title={`${seg.label}: ${formatOfflineBytes(seg.bytes)}`}
                />
              ) : null
            )
          ) : (
            <div className="h-full w-0 bg-emerald-500/40" />
          )}
        </div>

        {breakdown.availableDeviceBytes !== null && (
          <p className="text-[11px] font-mono text-slate-400 flex flex-wrap items-center justify-between gap-2">
            <span>
              Available:{' '}
              <span className="text-emerald-300 font-semibold">
                {formatOfflineBytes(breakdown.availableDeviceBytes)}
              </span>
            </span>
            {breakdown.deviceUsageBytes !== null && breakdown.deviceQuotaBytes !== null && (
              <span>
                {formatOfflineBytes(breakdown.deviceUsageBytes)} / {formatOfflineBytes(breakdown.deviceQuotaBytes)}
              </span>
            )}
          </p>
        )}
      </div>

      {/* Category Breakdown Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-1">
        {breakdown.segments.map((seg) => {
          const Icon =
            seg.key === 'episodes' ? Film : seg.key === 'manga' ? BookOpen : BookText;
          return (
            <div
              key={seg.key}
              className="py-1.5 border-b border-white/[0.06] sm:border-b-0 space-y-1"
            >
              <div className="flex items-center gap-2 min-w-0">
                <span className={`w-2 h-2 rounded-full shrink-0 ${SEGMENT_DOT_CLASSES[seg.key]}`} />
                <Icon className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                <p className="text-xs font-semibold text-white truncate">{seg.label}</p>
              </div>
              <div className="flex items-baseline justify-between gap-2 pl-4">
                <span className="text-[11px] font-mono text-slate-400 tabular-nums whitespace-nowrap">
                  {seg.count} saved
                </span>
                <span className="text-xs font-mono font-semibold text-emerald-300 tabular-nums whitespace-nowrap">
                  {formatOfflineBytes(seg.bytes)}
                </span>
              </div>
            </div>
          );
        })}
      </div>

      {/* Quick-Action Footer */}
      <div className="pt-3 border-t border-emerald-400/15 flex flex-wrap items-center justify-between gap-4">
        <button
          type="button"
          onClick={onOpenDownloads}
          className="p-0 bg-transparent border-0 text-xs font-semibold text-emerald-300 hover:text-white transition-colors cursor-pointer"
        >
          Manage Downloads
        </button>

        {confirmClear ? (
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-xs text-amber-300 font-medium">
              Delete all offline files?
            </span>
            <button
              type="button"
              disabled={clearing}
              data-testid="storage-usage-confirm-clear-btn"
              onClick={handleConfirmClear}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-amber-600 hover:bg-amber-500 disabled:opacity-50 border-0 text-xs font-semibold text-white transition-colors cursor-pointer"
            >
              {clearing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
              <span>{clearing ? 'Clearing...' : 'Confirm Clear All'}</span>
            </button>
            <button
              type="button"
              disabled={clearing}
              onClick={() => setConfirmClear(false)}
              className="p-0 bg-transparent border-0 text-xs font-medium text-slate-300 hover:text-white transition-colors cursor-pointer"
            >
              Cancel
            </button>
          </div>
        ) : (
          <button
            type="button"
            disabled={!canClearCache || clearing}
            data-testid="storage-usage-clear-btn"
            onClick={() => setConfirmClear(true)}
            className="inline-flex items-center gap-1.5 p-0 bg-transparent border-0 disabled:opacity-45 disabled:cursor-not-allowed text-xs font-semibold text-amber-300 hover:text-amber-200 transition-colors cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>Clear All Cached Media</span>
          </button>
        )}
      </div>
    </section>
  );
}
