import React, { useCallback, useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import jsQR from 'jsqr';
import {
  AlertCircle,
  Camera,
  Check,
  CheckCircle2,
  Copy,
  Film,
  Loader2,
  Play,
  QrCode,
  RefreshCw,
  X,
} from 'lucide-react';
import type { OfflineEpisodeRecord } from '../lib/offlineStorage';
import {
  startQrEpisodeReceiver,
  startQrEpisodeSender,
  type QrShareController,
  type ShareTransferProgress,
} from '../lib/qrVideoTransferClient';
import { formatDownloadSpeed } from '../utils/batchDownloadLogic';
import { formatOfflineBytes } from '../utils/offlineManifestLogic';
import {
  buildQrShareUrl,
  normalizeQrShareCode,
  parseQrShareCode,
} from '../utils/qrVideoShareLogic';

interface BarcodeDetectorLike {
  detect: (source: HTMLVideoElement | HTMLCanvasElement) => Promise<Array<{ rawValue?: string }>>;
}

export interface QrVideoShareModalProps {
  open: boolean;
  mode: 'send' | 'receive';
  episode?: OfflineEpisodeRecord | null;
  availableEpisodes?: OfflineEpisodeRecord[];
  initialCode?: string | null;
  onClose: () => void;
  onSelectEpisode?: (episode: OfflineEpisodeRecord) => void;
  onReceiveComplete: (episode?: OfflineEpisodeRecord) => Promise<void> | void;
  onWatchOffline?: (episode: OfflineEpisodeRecord) => void;
}

export function QrVideoShareModal({
  open,
  mode,
  episode,
  availableEpisodes = [],
  initialCode,
  onClose,
  onSelectEpisode,
  onReceiveComplete,
  onWatchOffline,
}: QrVideoShareModalProps) {
  const [progress, setProgress] = useState<ShareTransferProgress | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [copied, setCopied] = useState(false);
  const [manualCodeInput, setManualCodeInput] = useState('');
  const [cameraStatus, setCameraStatus] = useState<'idle' | 'starting' | 'scanning' | 'unavailable'>('idle');
  const [cameraError, setCameraError] = useState<string>('');
  const [sessionNonce, setSessionNonce] = useState(0);

  const controllerRef = useRef<QrShareController | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const scanTimerRef = useRef<number | null>(null);
  const receiveCompleteHandledRef = useRef(false);

  const stopCamera = useCallback(() => {
    if (scanTimerRef.current !== null) {
      window.cancelAnimationFrame(scanTimerRef.current);
      scanTimerRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => {
        try {
          track.stop();
        } catch {
          // ignore
        }
      });
      streamRef.current = null;
    }
    if (videoRef.current) {
      try {
        videoRef.current.srcObject = null;
      } catch {
        // ignore
      }
    }
  }, []);

  const stopController = useCallback(() => {
    if (controllerRef.current) {
      controllerRef.current.close();
      controllerRef.current = null;
    }
  }, []);

  const handleClose = useCallback(() => {
    stopCamera();
    stopController();
    setProgress(null);
    setQrDataUrl('');
    setCameraStatus('idle');
    setCameraError('');
    setManualCodeInput('');
    receiveCompleteHandledRef.current = false;
    onClose();
  }, [onClose, stopCamera, stopController]);

  const startReceivingWithCode = useCallback(
    (rawInput: string) => {
      const code = parseQrShareCode(rawInput);
      if (!code) {
        setCameraError('Enter a valid 6-character share code.');
        return;
      }
      stopCamera();
      stopController();
      setCameraError('');
      receiveCompleteHandledRef.current = false;
      controllerRef.current = startQrEpisodeReceiver(code, (next) => {
        setProgress(next);
        if (next.stage === 'complete' && !receiveCompleteHandledRef.current) {
          receiveCompleteHandledRef.current = true;
          void onReceiveComplete(next.episode);
        }
      });
    },
    [onReceiveComplete, stopCamera, stopController]
  );

  // Close cleanly on Escape
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        handleClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, handleClose]);

  // Sender flow
  useEffect(() => {
    if (!open || mode !== 'send' || !episode) return;
    stopCamera();
    stopController();
    setQrDataUrl('');
    setCopied(false);

    controllerRef.current = startQrEpisodeSender(episode, (next) => {
      setProgress(next);
    });

    return () => {
      stopController();
    };
  }, [open, mode, episode, sessionNonce, stopCamera, stopController]);

  // Generate QR image when sender receives its share code
  useEffect(() => {
    if (!open || mode !== 'send' || !progress?.code) {
      setQrDataUrl('');
      return;
    }
    let cancelled = false;
    const shareUrl = buildQrShareUrl(window.location.origin, progress.code);
    QRCode.toDataURL(shareUrl, {
      width: 260,
      margin: 2,
      errorCorrectionLevel: 'M',
      color: {
        dark: '#050706',
        light: '#FFFFFF',
      },
    })
      .then((url) => {
        if (!cancelled) setQrDataUrl(url);
      })
      .catch(() => {
        if (!cancelled) setQrDataUrl('');
      });

    return () => {
      cancelled = true;
    };
  }, [open, mode, progress?.code]);

  // Receiver auto-join if launched from QR URL (?receive=CODE)
  useEffect(() => {
    if (!open || mode !== 'receive') return;
    const parsedInitial = parseQrShareCode(initialCode);
    if (parsedInitial) {
      setManualCodeInput(parsedInitial);
      startReceivingWithCode(parsedInitial);
      return () => {
        stopController();
      };
    }
    return undefined;
  }, [open, mode, initialCode, startReceivingWithCode, stopController]);

  // Receiver camera QR scanner when waiting for a scan
  useEffect(() => {
    if (!open || mode !== 'receive') return;
    if (parseQrShareCode(initialCode)) return;
    if (progress) return;

    let cancelled = false;
    let lastFrameScannedAt = 0;

    const startScanner = async () => {
      if (
        typeof navigator === 'undefined' ||
        !navigator.mediaDevices ||
        typeof navigator.mediaDevices.getUserMedia !== 'function'
      ) {
        setCameraStatus('unavailable');
        setCameraError('Camera scanning is unavailable here. Enter the 6-character code below.');
        return;
      }

      setCameraStatus('starting');
      setCameraError('');

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' } },
          audio: false,
        });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        const videoEl = videoRef.current;
        if (!videoEl) return;
        videoEl.srcObject = stream;
        await videoEl.play().catch(() => {});
        if (cancelled) return;
        setCameraStatus('scanning');

        const winWithDetector = window as unknown as {
          BarcodeDetector?: new (opts?: { formats?: string[] }) => BarcodeDetectorLike;
        };
        let nativeDetector: BarcodeDetectorLike | null = null;
        if (typeof winWithDetector.BarcodeDetector === 'function') {
          try {
            nativeDetector = new winWithDetector.BarcodeDetector({ formats: ['qr_code'] });
          } catch {
            nativeDetector = null;
          }
        }

        const scanFrame = (timestamp: number) => {
          if (cancelled || !videoRef.current) return;
          const v = videoRef.current;
          if (timestamp - lastFrameScannedAt >= 150 && v.readyState >= 2 && v.videoWidth > 0 && v.videoHeight > 0) {
            lastFrameScannedAt = timestamp;
            if (nativeDetector) {
              nativeDetector
                .detect(v)
                .then((codes) => {
                  if (cancelled) return;
                  for (const item of codes) {
                    const parsed = parseQrShareCode(item.rawValue);
                    if (parsed) {
                      startReceivingWithCode(parsed);
                      return;
                    }
                  }
                })
                .catch(() => {});
            } else {
              const canvas = canvasRef.current;
              if (canvas) {
                const maxSide = 420;
                const scale = Math.min(1, maxSide / Math.max(v.videoWidth, v.videoHeight));
                const targetW = Math.max(120, Math.round(v.videoWidth * scale));
                const targetH = Math.max(120, Math.round(v.videoHeight * scale));
                if (canvas.width !== targetW || canvas.height !== targetH) {
                  canvas.width = targetW;
                  canvas.height = targetH;
                }
                const ctx = canvas.getContext('2d', { willReadFrequently: true });
                if (ctx) {
                  ctx.drawImage(v, 0, 0, targetW, targetH);
                  const imgData = ctx.getImageData(0, 0, targetW, targetH);
                  const result = jsQR(imgData.data, targetW, targetH, {
                    inversionAttempts: 'dontInvert',
                  });
                  if (result?.data) {
                    const parsed = parseQrShareCode(result.data);
                    if (parsed) {
                      startReceivingWithCode(parsed);
                      return;
                    }
                  }
                }
              }
            }
          }
          scanTimerRef.current = window.requestAnimationFrame(scanFrame);
        };

        scanTimerRef.current = window.requestAnimationFrame(scanFrame);
      } catch {
        if (!cancelled) {
          setCameraStatus('unavailable');
          setCameraError('Allow camera access or enter the 6-character code from the other phone.');
        }
      }
    };

    void startScanner();

    return () => {
      cancelled = true;
      stopCamera();
    };
  }, [open, mode, initialCode, progress, startReceivingWithCode, stopCamera]);

  if (!open) return null;

  const activeEpisode = mode === 'send' ? episode : progress?.episode;
  const speedText = progress?.speedBytesPerSec
    ? formatDownloadSpeed(progress.speedBytesPerSec)
    : '';
  const totalBytes = progress?.totalBytes || activeEpisode?.totalBytes || 0;
  const transferredBytes = progress?.transferredBytes || 0;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-3 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label={mode === 'send' ? 'Share episode via QR code' : 'Scan QR code to receive episode'}
      onClick={handleClose}
    >
      <div
        className="w-full max-w-md max-h-[90vh] overflow-y-auto rounded-2xl border border-emerald-400/20 bg-[#0A0F0D] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-4 sm:px-5 py-3.5 border-b border-emerald-400/15">
          <div className="flex items-center gap-2.5">
            <QrCode className="w-5 h-5 text-emerald-400 shrink-0" />
            <h2 className="font-display text-base sm:text-lg font-bold text-white">
              {mode === 'send' ? 'Share Video via QR' : 'Receive Video'}
            </h2>
          </div>
          <button
            type="button"
            onClick={handleClose}
            aria-label="Close QR share"
            className="min-w-[44px] min-h-[44px] inline-flex items-center justify-center bg-transparent border-0 text-slate-400 hover:text-white cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-4 sm:p-5 space-y-5">
          {/* Episode info when known */}
          {activeEpisode && (
            <div className="flex items-center gap-3 pb-3.5 border-b border-white/[0.06]">
              <div className="w-11 h-16 rounded-md overflow-hidden bg-[#121B16] shrink-0">
                {activeEpisode.posterImage ? (
                  <img
                    src={activeEpisode.posterImage}
                    alt={activeEpisode.animeTitle}
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <div className="w-full h-full flex items-center justify-center text-slate-500">
                    <Film className="w-4 h-4" />
                  </div>
                )}
              </div>
              <div className="min-w-0 flex-1 space-y-0.5">
                <p className="text-sm font-semibold text-white truncate">
                  {activeEpisode.animeTitle}
                </p>
                <p className="text-xs text-slate-300 truncate">
                  S{activeEpisode.seasonNumber} · Ep {activeEpisode.episodeNumber}
                  {activeEpisode.episodeTitle ? ` — ${activeEpisode.episodeTitle}` : ''}
                </p>
                <p className="text-[11px] font-mono text-slate-400">
                  {activeEpisode.audioTrack.toUpperCase()} · {activeEpisode.quality} ·{' '}
                  {formatOfflineBytes(totalBytes)}
                </p>
              </div>
            </div>
          )}

          {/* SENDER VIEW */}
          {mode === 'send' && !episode && (
            <div className="space-y-3">
              {availableEpisodes.length === 0 ? (
                <div className="py-8 text-center space-y-2">
                  <Film className="w-8 h-8 text-slate-500 mx-auto" />
                  <p className="text-sm font-medium text-white">No downloaded episodes yet</p>
                  <p className="text-xs text-slate-400">
                    Download an episode first, then share it here.
                  </p>
                </div>
              ) : (
                <div className="divide-y divide-white/[0.06] max-h-72 overflow-y-auto">
                  {availableEpisodes.map((ep) => (
                    <button
                      key={ep.id}
                      type="button"
                      onClick={() => onSelectEpisode?.(ep)}
                      className="w-full py-2.5 flex items-center justify-between gap-3 text-left bg-transparent border-0 hover:text-emerald-300 transition-colors cursor-pointer"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="w-9 h-12 rounded overflow-hidden bg-[#121B16] shrink-0">
                          {ep.posterImage ? (
                            <img
                              src={ep.posterImage}
                              alt={ep.animeTitle}
                              referrerPolicy="no-referrer"
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            <div className="w-full h-full flex items-center justify-center text-slate-500">
                              <Film className="w-4 h-4" />
                            </div>
                          )}
                        </div>
                        <div className="min-w-0">
                          <p className="text-xs font-semibold text-white truncate">{ep.animeTitle}</p>
                          <p className="text-[11px] font-mono text-slate-400 truncate">
                            S{ep.seasonNumber} · Ep {ep.episodeNumber} · {formatOfflineBytes(ep.totalBytes)}
                          </p>
                        </div>
                      </div>
                      <QrCode className="w-4 h-4 text-emerald-400 shrink-0" />
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {mode === 'send' && episode && (
            <div className="space-y-4">
              {(!progress || progress.stage === 'connecting' || progress.stage === 'waiting_peer') && (
                <>
                  <div className="flex flex-col items-center justify-center space-y-3">
                    {qrDataUrl ? (
                      <div className="rounded-xl bg-white p-2.5 shadow-lg">
                        <img
                          src={qrDataUrl}
                          alt={`QR code for ${progress?.code || ''}`}
                          className="w-52 h-52 sm:w-56 sm:h-56 block"
                        />
                      </div>
                    ) : (
                      <div className="w-56 h-56 rounded-xl bg-white/5 flex items-center justify-center text-slate-400">
                        <Loader2 className="w-7 h-7 animate-spin text-emerald-400" />
                      </div>
                    )}

                    {progress?.code && (
                      <p className="text-2xl font-mono font-bold tracking-[0.25em] text-white">
                        {progress.code}
                      </p>
                    )}
                  </div>

                  {progress?.code && (
                    <div className="flex flex-col items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          const shareUrl = buildQrShareUrl(window.location.origin, progress.code);
                          void navigator.clipboard?.writeText(shareUrl).then(() => {
                            setCopied(true);
                            setTimeout(() => setCopied(false), 2000);
                          });
                        }}
                        className="min-h-[44px] inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-white/10 hover:bg-white/15 text-xs font-semibold text-white cursor-pointer"
                      >
                        {copied ? (
                          <Check className="w-4 h-4 text-emerald-400" />
                        ) : (
                          <Copy className="w-4 h-4" />
                        )}
                        <span>{copied ? 'Link Copied' : 'Copy Link'}</span>
                      </button>
                    </div>
                  )}
                </>
              )}

              {progress &&
                (progress.stage === 'negotiating' ||
                  progress.stage === 'transferring' ||
                  progress.stage === 'saving') && (
                  <div className="space-y-3 py-2">
                    <div className="flex items-center justify-between text-xs font-mono">
                      <span className="text-slate-300">
                        {progress.stage === 'negotiating'
                          ? 'Connecting devices...'
                          : progress.stage === 'saving'
                          ? 'Finishing save on receiver...'
                          : progress.transport === 'p2p'
                          ? 'Sending Direct P2P'
                          : 'Sending Video'}
                      </span>
                      <span className="font-semibold text-emerald-300 tabular-nums">
                        {progress.percent}%
                      </span>
                    </div>
                    <div className="h-2 w-full rounded-full bg-white/10 overflow-hidden">
                      <div
                        className="h-full bg-gradient-to-r from-emerald-500 to-madder-500 transition-all duration-150"
                        style={{ width: `${progress.percent}%` }}
                      />
                    </div>
                    <div className="flex items-center justify-between text-[11px] font-mono text-slate-400">
                      <span>
                        {formatOfflineBytes(transferredBytes)} / {formatOfflineBytes(totalBytes)}
                      </span>
                      {speedText && <span className="text-emerald-300">{speedText}</span>}
                    </div>
                  </div>
                )}

              {progress?.stage === 'complete' && (
                <div className="py-5 text-center space-y-3">
                  <CheckCircle2 className="w-11 h-11 text-emerald-400 mx-auto" />
                  <p className="text-sm font-semibold text-white">Video Sent</p>
                  <p className="text-xs text-slate-400">
                    The episode is now saved offline on the receiving phone.
                  </p>
                  <button
                    type="button"
                    onClick={handleClose}
                    className="min-h-[44px] inline-flex items-center justify-center px-6 py-2 rounded-lg bg-madder-600 hover:bg-madder-500 text-xs font-semibold text-white cursor-pointer"
                  >
                    Done
                  </button>
                </div>
              )}

              {progress?.stage === 'error' && (
                <div className="py-4 text-center space-y-3">
                  <AlertCircle className="w-9 h-9 text-amber-400 mx-auto" />
                  <p className="text-xs text-amber-300">{progress.errorMessage}</p>
                  <button
                    type="button"
                    onClick={() => setSessionNonce((n) => n + 1)}
                    className="min-h-[44px] inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-madder-600 hover:bg-madder-500 text-xs font-semibold text-white cursor-pointer"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>New QR Code</span>
                  </button>
                </div>
              )}
            </div>
          )}

          {/* RECEIVER VIEW */}
          {mode === 'receive' && (
            <div className="space-y-4">
              {!progress && (
                <>
                  <div className="relative aspect-square w-full max-w-[260px] mx-auto rounded-xl overflow-hidden bg-black border border-emerald-400/25">
                    <video
                      ref={videoRef}
                      playsInline
                      muted
                      autoPlay
                      className="w-full h-full object-cover"
                    />
                    <canvas ref={canvasRef} className="hidden" />

                    {/* Scan reticle */}
                    {cameraStatus === 'scanning' && (
                      <div className="pointer-events-none absolute inset-6 border border-emerald-400/60 rounded-lg" />
                    )}

                    {(cameraStatus === 'starting' || cameraStatus === 'idle') && (
                      <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-xs text-slate-300 bg-black/70">
                        <Loader2 className="w-6 h-6 animate-spin text-emerald-400" />
                        <span>Starting camera...</span>
                      </div>
                    )}

                    {cameraStatus === 'unavailable' && (
                      <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 px-4 text-center text-xs text-slate-300 bg-[#050706]">
                        <Camera className="w-7 h-7 text-slate-500" />
                        <span>Camera unavailable</span>
                      </div>
                    )}
                  </div>

                  {cameraError && (
                    <p className="text-xs text-amber-300 text-center">{cameraError}</p>
                  )}

                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      startReceivingWithCode(manualCodeInput);
                    }}
                    className="space-y-2 pt-2 border-t border-white/[0.06]"
                  >
                    <label
                      htmlFor="qr-manual-code-input"
                      className="block text-xs text-slate-400"
                    >
                      Or enter share code
                    </label>
                    <div className="flex items-center gap-2">
                      <input
                        id="qr-manual-code-input"
                        type="text"
                        value={manualCodeInput}
                        onChange={(e) =>
                          setManualCodeInput(normalizeQrShareCode(e.target.value) || e.target.value.toUpperCase())
                        }
                        placeholder="ABC123"
                        className="flex-1 min-h-[44px] rounded-lg border border-white/15 bg-black/50 px-3 text-sm font-mono uppercase tracking-wider text-white placeholder:text-slate-600 focus:outline-none focus:border-emerald-400"
                      />
                      <button
                        type="submit"
                        className="min-h-[44px] px-4 rounded-lg bg-madder-600 hover:bg-madder-500 text-xs font-semibold text-white cursor-pointer shrink-0"
                      >
                        Receive
                      </button>
                    </div>
                  </form>
                </>
              )}

              {progress &&
                progress.stage !== 'complete' &&
                progress.stage !== 'error' && (
                  <div className="space-y-3 py-2">
                    <div className="flex items-center justify-between text-xs font-mono">
                      <span className="text-slate-300">
                        {progress.stage === 'connecting'
                          ? `Joining ${progress.code}...`
                          : progress.stage === 'negotiating'
                          ? 'Connecting to sender...'
                          : progress.stage === 'saving'
                          ? 'Saving to device...'
                          : progress.transport === 'p2p'
                          ? 'Receiving Direct P2P'
                          : 'Receiving Video'}
                      </span>
                      <span className="font-semibold text-emerald-300 tabular-nums">
                        {progress.percent}%
                      </span>
                    </div>
                    <div className="h-2 w-full rounded-full bg-white/10 overflow-hidden">
                      <div
                        className="h-full bg-gradient-to-r from-emerald-500 to-madder-500 transition-all duration-150"
                        style={{ width: `${progress.percent}%` }}
                      />
                    </div>
                    <div className="flex items-center justify-between text-[11px] font-mono text-slate-400">
                      <span>
                        {formatOfflineBytes(transferredBytes)}
                        {totalBytes > 0 ? ` / ${formatOfflineBytes(totalBytes)}` : ''}
                      </span>
                      {speedText && <span className="text-emerald-300">{speedText}</span>}
                    </div>
                  </div>
                )}

              {progress?.stage === 'complete' && (
                <div className="py-4 text-center space-y-3">
                  <CheckCircle2 className="w-11 h-11 text-emerald-400 mx-auto" />
                  <p className="text-sm font-semibold text-white">Saved to Device</p>
                  <p className="text-xs text-slate-400">
                    You can watch this episode anytime offline.
                  </p>
                  <div className="flex items-center justify-center gap-3 pt-1">
                    {progress.episode && onWatchOffline && (
                      <button
                        type="button"
                        onClick={() => {
                          const targetEp = progress.episode;
                          handleClose();
                          if (targetEp) onWatchOffline(targetEp);
                        }}
                        className="min-h-[44px] inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-madder-600 hover:bg-madder-500 text-xs font-semibold text-white cursor-pointer"
                      >
                        <Play className="w-3.5 h-3.5 fill-current" />
                        <span>Watch Offline</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={handleClose}
                      className="min-h-[44px] inline-flex items-center justify-center px-5 py-2 rounded-lg bg-white/10 hover:bg-white/15 text-xs font-semibold text-white cursor-pointer"
                    >
                      Done
                    </button>
                  </div>
                </div>
              )}

              {progress?.stage === 'error' && (
                <div className="py-4 text-center space-y-3">
                  <AlertCircle className="w-9 h-9 text-amber-400 mx-auto" />
                  <p className="text-xs text-amber-300">{progress.errorMessage}</p>
                  <button
                    type="button"
                    onClick={() => {
                      stopController();
                      setProgress(null);
                      setCameraError('');
                    }}
                    className="min-h-[44px] inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-madder-600 hover:bg-madder-500 text-xs font-semibold text-white cursor-pointer"
                  >
                    <Camera className="w-3.5 h-3.5" />
                    <span>Scan Again</span>
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
