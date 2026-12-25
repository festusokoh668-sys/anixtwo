import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import QRCode from 'qrcode';
import jsQR from 'jsqr';
import {
  AlertCircle,
  Camera,
  Check,
  CheckCircle2,
  Copy,
  Film,
  ImageUp,
  ListChecks,
  Loader2,
  Pause,
  Play,
  Plus,
  QrCode,
  RefreshCw,
  Search,
  Send,
  Smartphone,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import type { OfflineEpisodeRecord } from '../lib/offlineStorage';
import {
  startQrEpisodeReceiver,
  startQrPairSenderSession,
  type QrSenderSessionController,
  type QrShareController,
  type ShareTransferProgress,
} from '../lib/qrVideoTransferClient';
import { sanitizeRealImageUrl } from '../utils/animeImageLogic';
import { formatDownloadSpeed } from '../utils/batchDownloadLogic';
import { formatOfflineBytes } from '../utils/offlineManifestLogic';
import {
  formatQueueStatusLabel,
  formatShareEta,
  type ShareQueueItemState,
  type ShareTransferMode,
} from '../utils/qrTransferQueueLogic';
import {
  buildQrShareUrl,
  normalizeQrShareCode,
  parseQrShareInput,
} from '../utils/qrVideoShareLogic';

interface BarcodeDetectorLike {
  detect: (source: HTMLVideoElement | HTMLCanvasElement) => Promise<Array<{ rawValue?: string }>>;
}

export interface QrVideoShareModalProps {
  open: boolean;
  mode: 'send' | 'receive';
  episode?: OfflineEpisodeRecord | null;
  availableEpisodes?: OfflineEpisodeRecord[];
  initialSelectedEpisodeIds?: string[];
  initialCode?: string | null;
  fallbackRelayOrigin?: string | null;
  onClose: () => void;
  onSelectEpisode?: (episode: OfflineEpisodeRecord) => void;
  onReceiveComplete: (episode?: OfflineEpisodeRecord) => Promise<void> | void;
  onWatchOffline?: (episode: OfflineEpisodeRecord) => void;
}

function decodeQrFromCanvas(canvas: HTMLCanvasElement): string | null {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const res = jsQR(imgData.data, canvas.width, canvas.height, {
    inversionAttempts: 'attemptBoth',
  });
  return res?.data ? res.data : null;
}

export function QrVideoShareModal({
  open,
  mode,
  episode,
  availableEpisodes = [],
  initialSelectedEpisodeIds,
  initialCode,
  fallbackRelayOrigin,
  onClose,
  onReceiveComplete,
  onWatchOffline,
}: QrVideoShareModalProps) {
  const [progress, setProgress] = useState<ShareTransferProgress | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [copied, setCopied] = useState(false);
  const [manualCodeInput, setManualCodeInput] = useState('');
  const [showManualInput, setShowManualInput] = useState(false);
  const [cameraStatus, setCameraStatus] = useState<'idle' | 'starting' | 'scanning' | 'unavailable'>('idle');
  const [cameraError, setCameraError] = useState<string>('');
  const [sessionNonce, setSessionNonce] = useState(0);
  const [receivedEpisodes, setReceivedEpisodes] = useState<OfflineEpisodeRecord[]>([]);
  const [senderScanAnswerOpen, setSenderScanAnswerOpen] = useState(false);
  const [sendActionError, setSendActionError] = useState<string>('');
  const [autoInitialDismissed, setAutoInitialDismissed] = useState(false);
  const [transferMode, setTransferMode] = useState<ShareTransferMode>('online');
  const [selectedEpisodeIds, setSelectedEpisodeIds] = useState<string[]>([]);
  const [prePairPickerOpen, setPrePairPickerOpen] = useState(false);
  const [episodeSearchQuery, setEpisodeSearchQuery] = useState('');

  const senderControllerRef = useRef<QrSenderSessionController | null>(null);
  const receiverControllerRef = useRef<QrShareController | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const scanTimerRef = useRef<number | null>(null);
  const handledAutoInitialRef = useRef<string | null>(null);
  const autoSentInitialRef = useRef<boolean>(false);
  const lastScannedRawRef = useRef<string>('');
  const onReceiveCompleteRef = useRef(onReceiveComplete);
  onReceiveCompleteRef.current = onReceiveComplete;
  const fallbackRelayOriginRef = useRef(fallbackRelayOrigin);
  fallbackRelayOriginRef.current = fallbackRelayOrigin;

  const hasAvailableEpisodes = availableEpisodes.length > 0;
  const effectiveInitialCode = autoInitialDismissed ? null : initialCode;
  const isTransferring = Boolean(
    progress &&
      (progress.stage === 'transferring' ||
        progress.stage === 'verifying' ||
        progress.stage === 'saving')
  );

  const sortedAvailableEpisodes = useMemo(() => {
    if (!episode) return availableEpisodes;
    const pinned = availableEpisodes.filter((ep) => ep.id === episode.id);
    const others = availableEpisodes.filter((ep) => ep.id !== episode.id);
    return [...pinned, ...others];
  }, [availableEpisodes, episode]);

  const filteredAvailableEpisodes = useMemo(() => {
    const q = episodeSearchQuery.trim().toLowerCase();
    if (!q) return sortedAvailableEpisodes;
    return sortedAvailableEpisodes.filter((ep) => {
      const text = `${ep.animeTitle} s${ep.seasonNumber} ep ${ep.episodeNumber} ${ep.episodeTitle || ''}`.toLowerCase();
      return text.indexOf(q) !== -1;
    });
  }, [sortedAvailableEpisodes, episodeSearchQuery]);

  const selectedEpisodeIdSet = useMemo(() => new Set(selectedEpisodeIds), [selectedEpisodeIds]);

  const selectedEpisodesList = useMemo(
    () => sortedAvailableEpisodes.filter((ep) => selectedEpisodeIdSet.has(ep.id)),
    [sortedAvailableEpisodes, selectedEpisodeIdSet]
  );

  const selectedTotalBytes = useMemo(
    () => selectedEpisodesList.reduce((acc, ep) => acc + Math.max(0, Number(ep.totalBytes) || 0), 0),
    [selectedEpisodesList]
  );

  const queueItemByEpisodeId = useMemo(() => {
    const map = new Map<string, ShareQueueItemState>();
    const items = progress?.batch?.items;
    if (items) {
      for (let i = 0; i < items.length; i += 1) {
        map.set(items[i].episodeId, items[i]);
      }
    }
    return map;
  }, [progress?.batch?.items]);

  const receivedEpisodeById = useMemo(() => {
    const map = new Map<string, OfflineEpisodeRecord>();
    for (let i = 0; i < receivedEpisodes.length; i += 1) {
      map.set(receivedEpisodes[i].id, receivedEpisodes[i]);
    }
    return map;
  }, [receivedEpisodes]);

  const toggleEpisodeSelection = useCallback((epId: string) => {
    setSelectedEpisodeIds((prev) =>
      prev.indexOf(epId) !== -1 ? prev.filter((id) => id !== epId) : [...prev, epId]
    );
  }, []);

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

  const stopControllers = useCallback(() => {
    if (senderControllerRef.current) {
      senderControllerRef.current.close();
      senderControllerRef.current = null;
    }
    if (receiverControllerRef.current) {
      receiverControllerRef.current.close();
      receiverControllerRef.current = null;
    }
  }, []);

  const handleClose = useCallback(() => {
    stopCamera();
    stopControllers();
    setProgress(null);
    setQrDataUrl('');
    setCameraStatus('idle');
    setCameraError('');
    setManualCodeInput('');
    setShowManualInput(false);
    setReceivedEpisodes([]);
    setSenderScanAnswerOpen(false);
    setSendActionError('');
    setAutoInitialDismissed(false);
    setTransferMode('online');
    setSelectedEpisodeIds([]);
    setPrePairPickerOpen(false);
    setEpisodeSearchQuery('');
    handledAutoInitialRef.current = null;
    autoSentInitialRef.current = false;
    lastScannedRawRef.current = '';
    onClose();
  }, [onClose, stopCamera, stopControllers]);

  const startReceivingFromScan = useCallback(
    (rawInput: string) => {
      const parsed = parseQrShareInput(rawInput);
      if (!parsed) {
        setCameraError('Could not recognize a valid Sora QR code.');
        return;
      }
      stopCamera();
      stopControllers();
      setCameraError('');
      setReceivedEpisodes([]);
      lastScannedRawRef.current = rawInput;

      receiverControllerRef.current = startQrEpisodeReceiver(
        rawInput,
        (next) => {
          setProgress(next);
        },
        async (savedEp) => {
          setReceivedEpisodes((prev) => {
            if (prev.some((item) => item.id === savedEp.id)) return prev;
            return [savedEp, ...prev];
          });
          await onReceiveCompleteRef.current(savedEp);
        },
        { fallbackRelayOrigin: fallbackRelayOriginRef.current }
      );
    },
    [stopCamera, stopControllers]
  );

  const handleScanImageFile = useCallback(
    (file: File | undefined) => {
      if (!file) return;
      const objectUrl = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        try {
          const maxSide = 960;
          const scale = Math.min(1, maxSide / Math.max(1, img.width, img.height));
          const targetW = Math.max(64, Math.round(img.width * scale));
          const targetH = Math.max(64, Math.round(img.height * scale));
          const canvas = document.createElement('canvas');
          canvas.width = targetW;
          canvas.height = targetH;
          const ctx = canvas.getContext('2d', { willReadFrequently: true });
          if (ctx) {
            ctx.drawImage(img, 0, 0, targetW, targetH);
            const decoded = decodeQrFromCanvas(canvas);
            if (decoded) {
              if (mode === 'send' && senderScanAnswerOpen && senderControllerRef.current) {
                void senderControllerRef.current
                  .acceptDirectP2pAnswer(decoded)
                  .then(() => {
                    stopCamera();
                    setSenderScanAnswerOpen(false);
                    setCameraError('');
                  })
                  .catch((err) => {
                    setCameraError(err instanceof Error ? err.message : 'Invalid confirmation QR.');
                  });
              } else {
                startReceivingFromScan(decoded);
              }
            } else {
              setCameraError('No QR code found in that image. Try cropping closer to the QR code.');
            }
          }
        } finally {
          URL.revokeObjectURL(objectUrl);
        }
      };
      img.onerror = () => {
        URL.revokeObjectURL(objectUrl);
        setCameraError('Could not read the selected image.');
      };
      img.src = objectUrl;
    },
    [mode, senderScanAnswerOpen, startReceivingFromScan, stopCamera]
  );

  // Prevent PWA auto-reload from tearing down an active QR sharing or receiving session
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const win = window as Window & { __soraHasActiveQrShare?: boolean };
    win.__soraHasActiveQrShare = Boolean(open);
    if (!open) {
      window.dispatchEvent(new Event('sora-qr-share-idle'));
    }
    return () => {
      win.__soraHasActiveQrShare = false;
      window.dispatchEvent(new Event('sora-qr-share-idle'));
    };
  }, [open]);

  // Ensure any active camera/controller is cleanly stopped on unmount
  useEffect(() => {
    return () => {
      stopCamera();
      stopControllers();
    };
  }, [stopCamera, stopControllers]);

  // Close cleanly on Escape when not actively transferring
  useEffect(() => {
    if (!open || isTransferring) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        handleClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, isTransferring, handleClose]);

  // Pre-seed selected episodes when opening Send modal with a single episode or multi-select batch
  useEffect(() => {
    if (!open || mode !== 'send') return;
    autoSentInitialRef.current = false;
    setPrePairPickerOpen(false);
    setEpisodeSearchQuery('');
    if (initialSelectedEpisodeIds && initialSelectedEpisodeIds.length > 0) {
      const validIds = new Set(availableEpisodes.map((ep) => ep.id));
      setSelectedEpisodeIds(initialSelectedEpisodeIds.filter((id) => validIds.has(id)));
    } else if (episode) {
      setSelectedEpisodeIds([episode.id]);
    } else {
      setSelectedEpisodeIds([]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, mode, episode?.id, initialSelectedEpisodeIds]);

  // Scan-first Sender session: ALWAYS start pairing room & show QR FIRST before starting transfer
  useEffect(() => {
    if (!open || mode !== 'send' || !hasAvailableEpisodes) return;
    stopCamera();
    stopControllers();
    setQrDataUrl('');
    setCopied(false);
    setSenderScanAnswerOpen(false);
    setSendActionError('');
    autoSentInitialRef.current = false;

    senderControllerRef.current = startQrPairSenderSession(
      (next) => {
        setProgress(next);
      },
      {
        fallbackRelayOrigin: fallbackRelayOriginRef.current,
        transferMode,
      }
    );

    return () => {
      stopControllers();
    };
  }, [open, mode, hasAvailableEpisodes, sessionNonce, transferMode, stopCamera, stopControllers]);

  // Xender/MovieBox flow: if sender pre-selected videos before scanning, auto-start batch on pairing
  useEffect(() => {
    if (
      !open ||
      mode !== 'send' ||
      !progress?.peerConnected ||
      autoSentInitialRef.current ||
      !senderControllerRef.current
    ) {
      return;
    }
    if (selectedEpisodesList.length === 0) return;
    autoSentInitialRef.current = true;
    const toSend = selectedEpisodesList.slice();
    setSelectedEpisodeIds([]);
    setPrePairPickerOpen(false);
    void senderControllerRef.current.sendEpisodes(toSend).catch((err) => {
      setSendActionError(err instanceof Error ? err.message : 'Unable to start queued share.');
    });
  }, [open, mode, progress?.peerConnected, selectedEpisodesList]);

  // Generate QR image whenever sender (or P2P offline receiver confirmation) has a payload/code
  useEffect(() => {
    if (!open) {
      setQrDataUrl('');
      return;
    }
    let qrText = '';
    if (mode === 'send' && !progress?.peerConnected) {
      if (progress?.qrPayload) {
        qrText = progress.qrPayload;
      } else if (progress?.code) {
        qrText = buildQrShareUrl(window.location.origin, progress.code, progress.relayOrigin || null);
      }
    } else if (mode === 'receive' && progress?.p2pOfflineMode && progress?.qrPayload && !progress.peerConnected) {
      qrText = progress.qrPayload;
    }

    if (!qrText) {
      setQrDataUrl('');
      return;
    }

    let cancelled = false;
    QRCode.toDataURL(qrText, {
      width: progress?.p2pOfflineMode ? 280 : 260,
      margin: progress?.p2pOfflineMode ? 3 : 2,
      errorCorrectionLevel: progress?.p2pOfflineMode ? 'L' : 'M',
      color: {
        dark: '#090A0D',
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
  }, [open, mode, progress?.code, progress?.relayOrigin, progress?.qrPayload, progress?.peerConnected, progress?.p2pOfflineMode]);

  // Reset initial dismissal when modal reopens with a fresh initialCode
  useEffect(() => {
    if (open) {
      setAutoInitialDismissed(false);
    }
  }, [open, initialCode]);

  // Receiver auto-join if launched from QR URL (?receive=CODE[&relay=...])
  useEffect(() => {
    if (!open || mode !== 'receive' || !effectiveInitialCode) return;
    const parsedInitial = parseQrShareInput(effectiveInitialCode);
    if (parsedInitial && handledAutoInitialRef.current !== effectiveInitialCode) {
      handledAutoInitialRef.current = effectiveInitialCode;
      if (parsedInitial.kind === 'room') {
        setManualCodeInput(parsedInitial.code);
      }
      startReceivingFromScan(effectiveInitialCode);
    }
  }, [open, mode, effectiveInitialCode, startReceivingFromScan]);

  // Camera scanner: runs in Receive scan step OR Sender Direct-P2P Confirmation scan step
  const shouldRunCameraScanner =
    open &&
    ((mode === 'receive' && !effectiveInitialCode && !progress) ||
      (mode === 'send' && senderScanAnswerOpen && !progress?.peerConnected));

  useEffect(() => {
    if (!shouldRunCameraScanner) return;

    let cancelled = false;
    let scanTriggered = false;
    let lastNativeScanAt = 0;
    let lastJsQrScanAt = 0;
    let detectorBusy = false;

    const handleScannedText = (decoded: string) => {
      if (cancelled || scanTriggered) return;
      if (mode === 'send' && senderScanAnswerOpen && senderControllerRef.current) {
        scanTriggered = true;
        void senderControllerRef.current
          .acceptDirectP2pAnswer(decoded)
          .then(() => {
            if (!cancelled) {
              stopCamera();
              setSenderScanAnswerOpen(false);
              setCameraError('');
            }
          })
          .catch(() => {
            scanTriggered = false;
          });
        return;
      }
      const parsed = parseQrShareInput(decoded);
      if (parsed) {
        scanTriggered = true;
        startReceivingFromScan(decoded);
      }
    };

    const startScanner = async () => {
      if (
        typeof navigator === 'undefined' ||
        !navigator.mediaDevices ||
        typeof navigator.mediaDevices.getUserMedia !== 'function'
      ) {
        setCameraStatus('unavailable');
        setCameraError('Camera scanning is unavailable here. Use "Scan QR Image" or enter code below.');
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
          if (v.readyState >= 2 && v.videoWidth > 0 && v.videoHeight > 0) {
            // Try native BarcodeDetector first when available
            if (nativeDetector && !detectorBusy && timestamp - lastNativeScanAt >= 160) {
              lastNativeScanAt = timestamp;
              detectorBusy = true;
              nativeDetector
                .detect(v)
                .then((codes) => {
                  if (cancelled) return;
                  for (let i = 0; i < codes.length; i += 1) {
                    const raw = codes[i]?.rawValue;
                    if (raw) {
                      handleScannedText(raw);
                      return;
                    }
                  }
                })
                .catch(() => {})
                .finally(() => {
                  detectorBusy = false;
                });
            }

            // Always also run jsQR fallback periodically so devices with flaky BarcodeDetector still decode fast
            const jsQrInterval = nativeDetector ? 360 : 140;
            if (!scanTriggered && timestamp - lastJsQrScanAt >= jsQrInterval) {
              lastJsQrScanAt = timestamp;
              const canvas = canvasRef.current;
              if (canvas) {
                const maxSide = 720;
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
                  const decoded = decodeQrFromCanvas(canvas);
                  if (decoded) {
                    handleScannedText(decoded);
                    return;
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
          setCameraError('Camera access was blocked. Use "Scan QR Image" or enter the code below.');
        }
      }
    };

    void startScanner();

    return () => {
      cancelled = true;
      stopCamera();
    };
  }, [shouldRunCameraScanner, mode, senderScanAnswerOpen, startReceivingFromScan, stopCamera]);

  if (!open) return null;

  const speedText = progress?.speedBytesPerSec
    ? formatDownloadSpeed(progress.speedBytesPerSec)
    : '';
  const etaText = formatShareEta(progress?.etaSeconds);
  const batchSummary = progress?.batch;
  const batchEtaText = formatShareEta(batchSummary?.etaSeconds);
  const hasWaitingInBatch = Boolean(
    batchSummary &&
      batchSummary.items.some(
        (it) =>
          it.status === 'waiting' ||
          it.status === 'preparing' ||
          it.status === 'sending' ||
          it.status === 'verifying' ||
          it.status === 'paused'
      )
  );
  const totalBytes = progress?.totalBytes || progress?.episode?.totalBytes || 0;
  const transferredBytes = progress?.transferredBytes || 0;
  const sentEpisodeIds = progress?.sentEpisodeIds || [];
  const activePosterUrl = sanitizeRealImageUrl(progress?.episode?.posterImage);

  const handleSendEpisodeClick = (targetEp: OfflineEpisodeRecord) => {
    if (!senderControllerRef.current || !progress?.peerConnected) return;
    setSendActionError('');
    if (isTransferring) {
      void senderControllerRef.current.sendEpisodes([targetEp]).catch((err) => {
        setSendActionError(err instanceof Error ? err.message : 'Unable to queue episode.');
      });
      return;
    }
    void senderControllerRef.current.sendEpisode(targetEp).catch((err) => {
      setSendActionError(err instanceof Error ? err.message : 'Unable to send episode.');
    });
  };

  const handleSendSelectedClick = () => {
    if (
      !senderControllerRef.current ||
      !progress?.peerConnected ||
      selectedEpisodesList.length === 0
    ) {
      return;
    }
    setSendActionError('');
    const batchToSend = selectedEpisodesList.slice();
    setSelectedEpisodeIds([]);
    void senderControllerRef.current.sendEpisodes(batchToSend).catch((err) => {
      setSendActionError(err instanceof Error ? err.message : 'Unable to start batch share.');
    });
  };

  const handleSendAllClick = () => {
    if (
      !senderControllerRef.current ||
      !progress?.peerConnected ||
      sortedAvailableEpisodes.length === 0
    ) {
      return;
    }
    setSendActionError('');
    setSelectedEpisodeIds([]);
    void senderControllerRef.current.sendEpisodes(sortedAvailableEpisodes).catch((err) => {
      setSendActionError(err instanceof Error ? err.message : 'Unable to start batch share.');
    });
  };

  const handleRetryFailedClick = () => {
    if (!senderControllerRef.current || !progress?.peerConnected) return;
    setSendActionError('');
    void senderControllerRef.current.retryFailed().catch((err) => {
      setSendActionError(err instanceof Error ? err.message : 'Unable to retry failed items.');
    });
  };

  const allowBackdropClose = !isTransferring;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-3 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label={mode === 'send' ? 'Share videos via QR code' : 'Scan QR code to receive videos'}
      onClick={() => {
        if (allowBackdropClose) handleClose();
      }}
    >
      <div
        className="w-full max-w-md max-h-[90vh] overflow-y-auto rounded-2xl border border-white/[0.08] bg-[#0B1C16] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-4 sm:px-5 py-3.5 border-b border-white/[0.08]">
          <div className="flex items-center gap-2.5">
            <QrCode className="w-5 h-5 text-emerald-400 shrink-0" />
            <div>
              <h2 className="font-display text-base sm:text-lg font-bold text-white leading-tight">
                {mode === 'send' ? 'Send via QR' : 'Receive'}
              </h2>
              {mode === 'send' && availableEpisodes.length > 0 && (
                <p className="text-[11px] font-mono text-emerald-300/80">
                  {progress?.peerConnected
                    ? 'Step 2 · Send'
                    : 'Step 1 · Scan QR'}
                </p>
              )}
            </div>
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
        <div className="p-4 sm:p-5 space-y-4">
          {/* Hidden image scanner input */}
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              handleScanImageFile(file);
            }}
          />

          {/* ──────────────────────── SENDER VIEW ──────────────────────── */}
          {mode === 'send' && availableEpisodes.length === 0 && (
            <div className="py-8 text-center space-y-2">
              <Film className="w-9 h-9 text-slate-500 mx-auto" />
              <p className="text-sm font-semibold text-white">No downloads</p>
              <p className="text-xs text-slate-400">Download an episode first.</p>
            </div>
          )}

          {mode === 'send' &&
            availableEpisodes.length > 0 &&
            !progress?.peerConnected &&
            progress?.stage !== 'error' && (
              <div className="space-y-4">
                {senderScanAnswerOpen ? (
                  <div className="space-y-3">
                    <p className="text-xs text-slate-300 text-center">
                      Scan receiver confirmation QR.
                    </p>
                    <div className="relative aspect-square w-full max-w-[260px] mx-auto rounded-xl overflow-hidden bg-black border border-white/[0.1]">
                      <video
                        ref={videoRef}
                        playsInline
                        muted
                        autoPlay
                        className="w-full h-full object-cover"
                      />
                      <canvas ref={canvasRef} className="hidden" />
                      {cameraStatus === 'scanning' && (
                        <div className="pointer-events-none absolute inset-6 border-2 border-emerald-400/70 rounded-lg" />
                      )}
                      {(cameraStatus === 'starting' || cameraStatus === 'idle') && (
                        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-xs text-slate-300 bg-black/70">
                          <Loader2 className="w-6 h-6 animate-spin text-emerald-400" />
                          <span>Starting camera...</span>
                        </div>
                      )}
                    </div>
                    {cameraError && (
                      <p className="text-xs text-amber-300 text-center">{cameraError}</p>
                    )}
                    <div className="flex items-center justify-center gap-2">
                      <button
                        type="button"
                        onClick={() => fileInputRef.current?.click()}
                        className="min-h-[42px] inline-flex items-center gap-2 px-3.5 py-2 rounded-lg bg-white/10 hover:bg-white/15 text-xs font-semibold text-white cursor-pointer"
                      >
                        <ImageUp className="w-4 h-4 text-emerald-300" />
                        <span>Scan QR Image</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          stopCamera();
                          setSenderScanAnswerOpen(false);
                        }}
                        className="min-h-[42px] px-4 py-2 rounded-lg bg-transparent border border-white/15 text-xs font-semibold text-slate-300 hover:text-white cursor-pointer"
                      >
                        Back to QR
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="grid grid-cols-2 gap-2 p-1 rounded-xl bg-black/35 border border-white/[0.08]">
                      <button
                        type="button"
                        onClick={() => {
                          if (transferMode !== 'online') setTransferMode('online');
                        }}
                        className={`min-h-[38px] inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                          transferMode === 'online'
                            ? 'bg-emerald-500/20 text-emerald-200 border border-emerald-400/30'
                            : 'bg-transparent text-slate-400 hover:text-white border border-transparent'
                        }`}
                      >
                        <Wifi className="w-3.5 h-3.5" />
                        <span>Online</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          if (transferMode !== 'offline') setTransferMode('offline');
                        }}
                        className={`min-h-[38px] inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                          transferMode === 'offline'
                            ? 'bg-amber-500/20 text-amber-200 border border-amber-400/30'
                            : 'bg-transparent text-slate-400 hover:text-white border border-transparent'
                        }`}
                      >
                        <WifiOff className="w-3.5 h-3.5" />
                        <span>Offline P2P</span>
                      </button>
                    </div>

                    <div className="flex flex-col items-center justify-center space-y-3">
                      {qrDataUrl ? (
                        <div className="rounded-2xl bg-white p-3 shadow-xl border border-emerald-300/30">
                          <img
                            src={qrDataUrl}
                            alt={`QR code for ${progress?.code || 'pairing'}`}
                            className="w-56 h-56 sm:w-60 sm:h-60 block"
                          />
                        </div>
                      ) : (
                        <div className="w-60 h-60 rounded-2xl bg-white/5 border border-white/10 flex flex-col items-center justify-center gap-2.5 text-slate-300">
                          <Loader2 className="w-7 h-7 animate-spin text-emerald-400" />
                          <span className="text-xs font-mono">Generating QR...</span>
                        </div>
                      )}

                      {progress?.code && (
                        <div className="text-center space-y-1">
                          <p className="text-2xl font-mono font-bold tracking-[0.25em] text-white">
                            {progress.code}
                          </p>
                          <p className="text-xs text-emerald-300/90 font-medium">
                            {selectedEpisodesList.length > 0
                              ? `Waiting for scan · ${selectedEpisodesList.length} video${
                                  selectedEpisodesList.length === 1 ? '' : 's'
                                } queued (${formatOfflineBytes(selectedTotalBytes)})`
                              : 'Waiting for scan...'}
                          </p>
                        </div>
                      )}
                    </div>

                    {/* Pre-pair Xender/MovieBox-style Multi-Video Selector */}
                    <div className="rounded-xl bg-black/30 border border-white/[0.08] p-2.5 space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <ListChecks className="w-4 h-4 text-emerald-400 shrink-0" />
                          <span className="text-xs font-semibold text-white truncate">
                            {selectedEpisodesList.length > 0
                              ? `${selectedEpisodesList.length} Selected · ${formatOfflineBytes(
                                  selectedTotalBytes
                                )}`
                              : 'Queue multiple videos (optional)'}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => setPrePairPickerOpen((prev) => !prev)}
                          className="min-h-[32px] px-2.5 py-1 rounded-lg bg-white/10 hover:bg-white/15 text-[11px] font-semibold text-emerald-200 cursor-pointer shrink-0"
                        >
                          {prePairPickerOpen
                            ? 'Hide List'
                            : selectedEpisodesList.length > 0
                            ? 'Edit Queue'
                            : `Select (${sortedAvailableEpisodes.length})`}
                        </button>
                      </div>

                      {prePairPickerOpen && (
                        <div className="space-y-2 pt-2 border-t border-white/[0.07]">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[11px] font-mono text-slate-400">
                              Auto-sends in order once scanned
                            </span>
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() =>
                                  setSelectedEpisodeIds(sortedAvailableEpisodes.map((ep) => ep.id))
                                }
                                className="px-2 py-1 rounded bg-white/10 hover:bg-white/15 text-[11px] font-semibold text-white cursor-pointer"
                              >
                                Select All
                              </button>
                              {selectedEpisodeIds.length > 0 && (
                                <button
                                  type="button"
                                  onClick={() => setSelectedEpisodeIds([])}
                                  className="px-2 py-1 rounded bg-transparent border border-white/15 hover:bg-white/10 text-[11px] font-semibold text-slate-300 cursor-pointer"
                                >
                                  Clear
                                </button>
                              )}
                            </div>
                          </div>

                          <div className="divide-y divide-white/[0.06] max-h-44 overflow-y-auto pr-1">
                            {sortedAvailableEpisodes.map((ep) => {
                              const checked = selectedEpisodeIdSet.has(ep.id);
                              const safePoster = sanitizeRealImageUrl(ep.posterImage);
                              return (
                                <label
                                  key={ep.id}
                                  className="py-2 flex items-center gap-2.5 cursor-pointer select-none"
                                >
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    onChange={() => toggleEpisodeSelection(ep.id)}
                                    className="w-4 h-4 accent-emerald-400 rounded shrink-0 cursor-pointer"
                                  />
                                  <div className="w-8 h-11 rounded overflow-hidden bg-[#0F261E] shrink-0">
                                    {safePoster ? (
                                      <img
                                        src={safePoster}
                                        alt={ep.animeTitle}
                                        referrerPolicy="no-referrer"
                                        className="w-full h-full object-cover"
                                      />
                                    ) : (
                                      <div className="w-full h-full flex items-center justify-center text-slate-500">
                                        <Film className="w-3.5 h-3.5" />
                                      </div>
                                    )}
                                  </div>
                                  <div className="min-w-0 flex-1">
                                    <p className="text-xs font-semibold text-white truncate">
                                      {ep.animeTitle}
                                    </p>
                                    <p className="text-[10px] font-mono text-slate-400 truncate">
                                      S{ep.seasonNumber} · Ep {ep.episodeNumber} ·{' '}
                                      {formatOfflineBytes(ep.totalBytes)}
                                    </p>
                                  </div>
                                </label>
                              );
                            })}
                          </div>
                        </div>
                      )}
                    </div>

                    {progress?.p2pOfflineMode ? (
                      <div className="flex flex-col items-center gap-2 pt-1">
                        <p className="text-[11px] text-amber-300/90 text-center">
                          Offline QR: scan on receiver, then confirm below.
                        </p>
                        <div className="flex flex-wrap items-center justify-center gap-2">
                          <button
                            type="button"
                            onClick={() => setSenderScanAnswerOpen(true)}
                            className="min-h-[44px] inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-madder-600 hover:bg-madder-500 text-xs font-semibold text-white cursor-pointer"
                          >
                            <Camera className="w-4 h-4" />
                            <span>Scan Confirmation QR</span>
                          </button>
                          <button
                            type="button"
                            onClick={handleClose}
                            className="min-h-[44px] px-4 py-2 rounded-lg bg-white/10 hover:bg-white/15 text-xs font-semibold text-slate-200 hover:text-white cursor-pointer"
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    ) : (
                      progress?.code && (
                        <div className="flex items-center justify-center gap-2 pt-1">
                          <button
                            type="button"
                            onClick={() => {
                              const shareUrl =
                                progress.qrPayload ||
                                buildQrShareUrl(
                                  window.location.origin,
                                  progress.code,
                                  progress.relayOrigin || null
                                );
                              void navigator.clipboard?.writeText(shareUrl).then(() => {
                                setCopied(true);
                                setTimeout(() => setCopied(false), 2000);
                              });
                            }}
                            className="min-h-[40px] inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-white/10 hover:bg-white/15 text-xs font-semibold text-white cursor-pointer"
                          >
                            {copied ? (
                              <Check className="w-4 h-4 text-emerald-400" />
                            ) : (
                              <Copy className="w-4 h-4" />
                            )}
                            <span>{copied ? 'Copied' : 'Copy Link'}</span>
                          </button>
                          <button
                            type="button"
                            onClick={handleClose}
                            className="min-h-[40px] px-4 py-2 rounded-lg bg-white/10 hover:bg-white/15 text-xs font-semibold text-slate-200 hover:text-white cursor-pointer"
                          >
                            Cancel
                          </button>
                        </div>
                      )
                    )}
                  </>
                )}
              </div>
            )}

          {/* STEP 2 ON SENDER: CONNECTED MULTI-SHARE WORKSPACE */}
          {mode === 'send' &&
            availableEpisodes.length > 0 &&
            progress?.peerConnected &&
            progress.stage !== 'error' && (
              <div className="space-y-4">
                <div className="flex items-center justify-between gap-2 px-3 py-2.5 rounded-xl bg-emerald-500/10 border border-white/[0.1]">
                  <div className="flex items-center gap-2 min-w-0">
                    <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                    <span className="text-xs font-semibold text-emerald-200 truncate">
                      Connected · Multi-Share Ready
                    </span>
                  </div>
                  <span className="text-[11px] font-mono text-emerald-300 shrink-0">
                    {progress.transport === 'p2p' ? 'Direct P2P' : 'Live Relay'}
                    {sentEpisodeIds.length > 0 ? ` · ${sentEpisodeIds.length} sent` : ''}
                  </span>
                </div>

                {/* Live transfer & batch progress bar */}
                {(isTransferring || (batchSummary && batchSummary.totalCount > 1)) && (
                  <div className="p-3 rounded-xl bg-white/[0.04] border border-white/[0.08] space-y-2">
                    {batchSummary && batchSummary.totalCount > 1 && (
                      <div className="space-y-1.5 pb-2 border-b border-white/[0.06]">
                        <div className="flex items-center justify-between text-[11px] font-mono text-emerald-300/95">
                          <span>
                            Batch {batchSummary.completedCount}/{batchSummary.totalCount} · Overall{' '}
                            {batchSummary.overallPercent}%
                          </span>
                          <span>
                            {formatOfflineBytes(batchSummary.transferredBytes)} /{' '}
                            {formatOfflineBytes(batchSummary.totalBytes)}
                            {batchEtaText ? ` · ${batchEtaText}` : ''}
                          </span>
                        </div>
                        <div className="h-1.5 w-full rounded-full bg-white/10 overflow-hidden">
                          <div
                            className="h-full bg-emerald-400 transition-all duration-150"
                            style={{ width: `${batchSummary.overallPercent}%` }}
                          />
                        </div>
                      </div>
                    )}

                    {isTransferring && progress.episode && (
                      <>
                        <div className="flex items-center justify-between text-xs gap-2">
                          <span className="font-semibold text-white truncate">
                            {batchSummary?.isPaused
                              ? `Paused · ${progress.episode.animeTitle} Ep ${progress.episode.episodeNumber}`
                              : progress.stage === 'verifying'
                              ? `Verifying ${progress.episode.animeTitle} Ep ${progress.episode.episodeNumber}...`
                              : progress.stage === 'saving'
                              ? `Saving ${progress.episode.animeTitle} Ep ${progress.episode.episodeNumber} on receiver...`
                              : `Sending ${progress.episode.animeTitle} · S${progress.episode.seasonNumber} Ep ${progress.episode.episodeNumber}`}
                          </span>
                          <span className="font-mono font-semibold text-emerald-300 tabular-nums shrink-0">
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
                          <span className="text-emerald-300">
                            {[speedText, etaText].filter(Boolean).join(' · ')}
                          </span>
                        </div>
                      </>
                    )}
                  </div>
                )}

                {sendActionError && (
                  <p className="text-xs text-amber-300">{sendActionError}</p>
                )}

                {/* ALL downloaded videos the sender has with Xender/MovieBox multi-select */}
                <div className="space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-slate-400">
                    <span>
                      Videos ({sortedAvailableEpisodes.length})
                      {selectedEpisodesList.length > 0
                        ? ` · ${selectedEpisodesList.length} selected (${formatOfflineBytes(
                            selectedTotalBytes
                          )})`
                        : sentEpisodeIds.length > 0
                        ? ` · ${sentEpisodeIds.length} sent`
                        : ''}
                    </span>

                    <div className="flex flex-wrap items-center gap-1.5">
                      {batchSummary && batchSummary.failedCount > 0 && !isTransferring && (
                        <button
                          type="button"
                          onClick={handleRetryFailedClick}
                          className="min-h-[34px] inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 text-amber-200 text-xs font-sans font-semibold cursor-pointer"
                        >
                          <RefreshCw className="w-3.5 h-3.5" />
                          <span>Retry Failed ({batchSummary.failedCount})</span>
                        </button>
                      )}

                      {hasWaitingInBatch && (
                        <button
                          type="button"
                          onClick={() => {
                            if (batchSummary?.isPaused) {
                              senderControllerRef.current?.resumeBatch();
                            } else {
                              senderControllerRef.current?.pauseBatch();
                            }
                          }}
                          className="min-h-[34px] inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-white/10 hover:bg-white/15 text-white text-xs font-sans font-semibold cursor-pointer"
                        >
                          {batchSummary?.isPaused ? (
                            <>
                              <Play className="w-3.5 h-3.5 fill-current" />
                              <span>Resume Batch</span>
                            </>
                          ) : (
                            <>
                              <Pause className="w-3.5 h-3.5" />
                              <span>Pause Batch</span>
                            </>
                          )}
                        </button>
                      )}

                      {sortedAvailableEpisodes.length > 1 && (
                        <button
                          type="button"
                          onClick={() => {
                            if (selectedEpisodeIds.length === sortedAvailableEpisodes.length) {
                              setSelectedEpisodeIds([]);
                            } else {
                              setSelectedEpisodeIds(sortedAvailableEpisodes.map((ep) => ep.id));
                            }
                          }}
                          className="min-h-[34px] px-2.5 py-1 rounded-lg bg-white/10 hover:bg-white/15 text-white text-xs font-sans font-semibold cursor-pointer"
                        >
                          {selectedEpisodeIds.length === sortedAvailableEpisodes.length
                            ? 'Clear'
                            : 'Select All'}
                        </button>
                      )}

                      {!hasWaitingInBatch &&
                        sortedAvailableEpisodes.length > 1 &&
                        selectedEpisodesList.length === 0 && (
                          <button
                            type="button"
                            disabled={isTransferring}
                            onClick={handleSendAllClick}
                            className="min-h-[34px] inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-madder-600 hover:bg-madder-500 text-white text-xs font-sans font-semibold cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                          >
                            <Send className="w-3.5 h-3.5" />
                            <span>Send All ({sortedAvailableEpisodes.length})</span>
                          </button>
                        )}
                    </div>
                  </div>

                  {sortedAvailableEpisodes.length > 5 && (
                    <div className="relative">
                      <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="text"
                        value={episodeSearchQuery}
                        onChange={(e) => setEpisodeSearchQuery(e.target.value)}
                        placeholder="Filter downloaded videos..."
                        className="w-full min-h-[36px] rounded-lg border border-white/10 bg-black/40 pl-8 pr-3 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-emerald-400"
                      />
                    </div>
                  )}

                  <div className="divide-y divide-white/[0.07] max-h-64 overflow-y-auto pr-1">
                    {filteredAvailableEpisodes.map((ep) => {
                      const queueItem = queueItemByEpisodeId.get(ep.id);
                      const isCurrentlySending = isTransferring && progress.sendingEpisodeId === ep.id;
                      const isQueuedWaiting =
                        queueItem?.status === 'waiting' || queueItem?.status === 'preparing';
                      const alreadySent = sentEpisodeIds.indexOf(ep.id) !== -1;
                      const safePoster = sanitizeRealImageUrl(ep.posterImage);
                      const isChecked = selectedEpisodeIdSet.has(ep.id);

                      return (
                        <div
                          key={ep.id}
                          className="py-2.5 flex items-center justify-between gap-2.5"
                        >
                          <div className="flex items-center gap-2.5 min-w-0 flex-1">
                            <input
                              type="checkbox"
                              checked={isChecked}
                              disabled={isCurrentlySending || isQueuedWaiting}
                              aria-label={`Select ${ep.animeTitle} Episode ${ep.episodeNumber}`}
                              onChange={() => toggleEpisodeSelection(ep.id)}
                              className="w-4 h-4 accent-emerald-400 rounded shrink-0 cursor-pointer disabled:opacity-40"
                            />
                            <div
                              onClick={() => {
                                if (!isCurrentlySending && !isQueuedWaiting) {
                                  toggleEpisodeSelection(ep.id);
                                }
                              }}
                              className="flex items-center gap-2.5 min-w-0 flex-1 cursor-pointer"
                            >
                              <div className="w-10 h-14 rounded-md overflow-hidden bg-[#0F261E] shrink-0">
                                {safePoster ? (
                                  <img
                                    src={safePoster}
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
                              <div className="min-w-0 flex-1">
                                <p className="text-xs sm:text-sm font-semibold text-white truncate">
                                  {ep.animeTitle}
                                </p>
                                <p className="text-[11px] text-slate-300 truncate">
                                  S{ep.seasonNumber} · Ep {ep.episodeNumber}
                                  {ep.episodeTitle ? ` — ${ep.episodeTitle}` : ''}
                                </p>
                                <p className="text-[10px] font-mono text-slate-400 truncate">
                                  {ep.audioTrack.toUpperCase()} · {ep.quality} ·{' '}
                                  {formatOfflineBytes(ep.totalBytes)}
                                  {queueItem && queueItem.status !== 'sending'
                                    ? ` · ${formatQueueStatusLabel(
                                        queueItem.status,
                                        queueItem.skippedDuplicate
                                      )}`
                                    : ''}
                                </p>
                                {queueItem?.status === 'failed' && queueItem.errorMessage && (
                                  <p className="text-[10px] text-amber-300 truncate">
                                    {queueItem.errorMessage}
                                  </p>
                                )}
                              </div>
                            </div>
                          </div>

                          <div className="shrink-0 flex items-center gap-1.5">
                            {isCurrentlySending ? (
                              <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-500/20 text-emerald-300 text-xs font-mono font-semibold">
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                <span>{progress.percent}%</span>
                              </span>
                            ) : isQueuedWaiting && queueItem ? (
                              <button
                                type="button"
                                onClick={() =>
                                  senderControllerRef.current?.removeFromQueue(queueItem.transferId)
                                }
                                aria-label={`Remove ${ep.animeTitle} Episode ${ep.episodeNumber} from queue`}
                                className="min-h-[36px] inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white/10 hover:bg-red-500/20 text-slate-300 hover:text-red-200 text-xs font-semibold cursor-pointer"
                              >
                                <X className="w-3.5 h-3.5" />
                                <span>Queued</span>
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() => handleSendEpisodeClick(ep)}
                                className={`min-h-[38px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                                  isTransferring
                                    ? 'bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-200'
                                    : alreadySent
                                    ? 'bg-white/10 hover:bg-white/15 text-emerald-300'
                                    : 'bg-madder-600 hover:bg-madder-500 text-white'
                                }`}
                              >
                                {isTransferring ? (
                                  <>
                                    <Plus className="w-3.5 h-3.5" />
                                    <span>Queue</span>
                                  </>
                                ) : alreadySent ? (
                                  <>
                                    <Check className="w-3.5 h-3.5" />
                                    <span>Send Again</span>
                                  </>
                                ) : (
                                  <>
                                    <Send className="w-3.5 h-3.5" />
                                    <span>Send</span>
                                  </>
                                )}
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>

                <div className="pt-2 border-t border-white/[0.08] flex flex-wrap items-center justify-between gap-2">
                  {selectedEpisodesList.length > 0 ? (
                    <button
                      type="button"
                      onClick={handleSendSelectedClick}
                      className="min-h-[42px] flex-1 inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg bg-madder-600 hover:bg-madder-500 text-xs font-semibold text-white cursor-pointer"
                    >
                      {isTransferring ? (
                        <Plus className="w-4 h-4" />
                      ) : (
                        <Send className="w-4 h-4" />
                      )}
                      <span>
                        {isTransferring
                          ? `Add to Queue (${selectedEpisodesList.length})`
                          : `Send Selected (${selectedEpisodesList.length}) · ${formatOfflineBytes(
                              selectedTotalBytes
                            )}`}
                      </span>
                    </button>
                  ) : (
                    <span className="text-[11px] text-slate-400">
                      Check multiple videos to share together
                    </span>
                  )}

                  <button
                    type="button"
                    onClick={handleClose}
                    className="min-h-[42px] px-5 py-2 rounded-lg bg-white/10 hover:bg-white/15 text-xs font-semibold text-white cursor-pointer"
                  >
                    Done
                  </button>
                </div>
              </div>
            )}

          {mode === 'send' && progress?.stage === 'error' && (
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

          {/* ──────────────────────── RECEIVER VIEW ──────────────────────── */}
          {mode === 'receive' && (
            <div className="space-y-4">
              {!progress && (
                <>
                  <div className="relative aspect-square w-full max-w-[260px] mx-auto rounded-xl overflow-hidden bg-black border border-white/[0.1]">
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
                      <div className="pointer-events-none absolute inset-6 border-2 border-emerald-400/70 rounded-lg" />
                    )}

                    {(cameraStatus === 'starting' || cameraStatus === 'idle') && (
                      <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-xs text-slate-300 bg-black/70">
                        <Loader2 className="w-6 h-6 animate-spin text-emerald-400" />
                        <span>Starting camera...</span>
                      </div>
                    )}

                    {cameraStatus === 'unavailable' && (
                      <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 px-4 text-center text-xs text-slate-300 bg-[#071510]">
                        <Camera className="w-7 h-7 text-slate-500" />
                        <span>Camera unavailable</span>
                      </div>
                    )}
                  </div>

                  {cameraError && (
                    <p className="text-xs text-amber-300 text-center">{cameraError}</p>
                  )}

                  <div className="flex flex-wrap items-center justify-center gap-2">
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="min-h-[40px] inline-flex items-center gap-2 px-3.5 py-2 rounded-lg bg-white/10 hover:bg-white/15 text-xs font-semibold text-white cursor-pointer"
                    >
                      <ImageUp className="w-4 h-4 text-emerald-300" />
                      <span>Scan QR Image</span>
                    </button>

                    {cameraStatus !== 'unavailable' && !showManualInput && (
                      <button
                        type="button"
                        onClick={() => setShowManualInput(true)}
                        className="min-h-[40px] px-3 py-2 bg-transparent border-0 text-xs text-slate-400 hover:text-white cursor-pointer"
                      >
                        Enter code manually
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={handleClose}
                      className="min-h-[40px] px-3.5 py-2 rounded-lg bg-white/10 hover:bg-white/15 text-xs font-semibold text-slate-200 hover:text-white cursor-pointer"
                    >
                      Cancel
                    </button>
                  </div>

                  {(showManualInput || cameraStatus === 'unavailable') && (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        startReceivingFromScan(manualCodeInput);
                      }}
                      className="space-y-2 pt-2 border-t border-white/[0.06]"
                    >
                      <label
                        htmlFor="qr-manual-code-input"
                        className="block text-xs text-slate-400"
                      >
                        Enter share code
                      </label>
                      <div className="flex items-center gap-2">
                        <input
                          id="qr-manual-code-input"
                          type="text"
                          value={manualCodeInput}
                          onChange={(e) =>
                            setManualCodeInput(
                              normalizeQrShareCode(e.target.value) || e.target.value.toUpperCase()
                            )
                          }
                          placeholder="ABC123"
                          className="flex-1 min-h-[44px] rounded-lg border border-white/15 bg-black/50 px-3 text-sm font-mono uppercase tracking-wider text-white placeholder:text-slate-600 focus:outline-none focus:border-emerald-400"
                        />
                        <button
                          type="submit"
                          className="min-h-[44px] px-4 rounded-lg bg-madder-600 hover:bg-madder-500 text-xs font-semibold text-white cursor-pointer shrink-0"
                        >
                          Connect
                        </button>
                      </div>
                    </form>
                  )}
                </>
              )}

              {/* Direct Offline P2P confirmation QR */}
              {progress?.p2pOfflineMode && progress?.qrPayload && !progress.peerConnected && (
                <div className="flex flex-col items-center space-y-3 text-center">
                  {qrDataUrl ? (
                    <div className="rounded-2xl bg-white p-3 shadow-xl">
                      <img src={qrDataUrl} alt="Confirmation QR" className="w-56 h-56 block" />
                    </div>
                  ) : (
                    <Loader2 className="w-7 h-7 animate-spin text-emerald-400" />
                  )}
                  <p className="text-xs text-emerald-300 font-medium">
                    Let sender scan to pair.
                  </p>
                </div>
              )}

              {progress &&
                progress.stage === 'connecting' &&
                !progress.qrPayload && (
                  <div className="py-6 flex flex-col items-center justify-center gap-2.5 text-xs text-slate-300">
                    <Loader2 className="w-7 h-7 animate-spin text-emerald-400" />
                    <span>Connecting {progress.code}...</span>
                  </div>
                )}

              {/* Receiver Paired & Idle or Multi-Receive Library */}
              {progress && progress.stage === 'paired' && (
                <div className="space-y-4">
                  <div className="flex items-center justify-between gap-2.5 px-3 py-2.5 rounded-xl bg-emerald-500/10 border border-white/[0.1]">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <Smartphone className="w-4 h-4 text-emerald-400 shrink-0" />
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-emerald-200">Paired</p>
                        <p className="text-[11px] text-slate-300">
                          {batchSummary && batchSummary.totalCount > 1
                            ? `Batch ${batchSummary.completedCount}/${batchSummary.totalCount} complete`
                            : receivedEpisodes.length > 0
                            ? 'Ready to receive more'
                            : 'Waiting for sender...'}
                        </p>
                      </div>
                    </div>
                    {batchSummary && batchSummary.totalCount > 1 && (
                      <span className="text-[11px] font-mono text-emerald-300 shrink-0">
                        {batchSummary.overallPercent}%
                      </span>
                    )}
                  </div>

                  {batchSummary && batchSummary.items.length > 0 ? (
                    <div className="space-y-2">
                      <p className="text-[11px] font-mono text-slate-400">
                        Share Queue ({batchSummary.completedCount}/{batchSummary.totalCount})
                      </p>
                      <div className="divide-y divide-white/[0.06] max-h-60 overflow-y-auto pr-1">
                        {batchSummary.items.map((item) => {
                          const savedMatch = receivedEpisodeById.get(item.episodeId);
                          const itemPoster = sanitizeRealImageUrl(item.posterImage);
                          return (
                            <div
                              key={item.transferId}
                              className="py-2 flex items-center justify-between gap-2.5"
                            >
                              <div className="flex items-center gap-2.5 min-w-0 flex-1">
                                <div className="w-9 h-12 rounded overflow-hidden bg-[#0F261E] shrink-0">
                                  {itemPoster ? (
                                    <img
                                      src={itemPoster}
                                      alt={item.title}
                                      referrerPolicy="no-referrer"
                                      className="w-full h-full object-cover"
                                    />
                                  ) : (
                                    <div className="w-full h-full flex items-center justify-center text-slate-500">
                                      <Film className="w-3.5 h-3.5" />
                                    </div>
                                  )}
                                </div>
                                <div className="min-w-0 flex-1">
                                  <p className="text-xs font-semibold text-white truncate">
                                    {item.title}
                                  </p>
                                  <p className="text-[10px] font-mono text-slate-400 truncate">
                                    {item.subtitle} · {formatOfflineBytes(item.sizeBytes)} ·{' '}
                                    {formatQueueStatusLabel(item.status, item.skippedDuplicate)}
                                  </p>
                                </div>
                              </div>
                              {savedMatch && onWatchOffline && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    handleClose();
                                    onWatchOffline(savedMatch);
                                  }}
                                  className="min-h-[36px] inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-madder-600 hover:bg-madder-500 text-xs font-semibold text-white cursor-pointer shrink-0"
                                >
                                  <Play className="w-3 h-3 fill-current" />
                                  <span>Watch</span>
                                </button>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ) : (
                    receivedEpisodes.length > 0 && (
                      <div className="space-y-2">
                        <p className="text-[11px] font-mono text-slate-400">
                          Received ({receivedEpisodes.length})
                        </p>
                        <div className="divide-y divide-white/[0.06] max-h-56 overflow-y-auto">
                          {receivedEpisodes.map((ep) => (
                            <div
                              key={ep.id}
                              className="py-2 flex items-center justify-between gap-2.5"
                            >
                              <div className="flex items-center gap-2.5 min-w-0">
                                <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                                <div className="min-w-0">
                                  <p className="text-xs font-semibold text-white truncate">
                                    {ep.animeTitle}
                                  </p>
                                  <p className="text-[11px] font-mono text-slate-400">
                                    S{ep.seasonNumber} · Ep {ep.episodeNumber} ·{' '}
                                    {formatOfflineBytes(ep.totalBytes)}
                                  </p>
                                </div>
                              </div>
                              {onWatchOffline && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    handleClose();
                                    onWatchOffline(ep);
                                  }}
                                  className="min-h-[38px] inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-madder-600 hover:bg-madder-500 text-xs font-semibold text-white cursor-pointer shrink-0"
                                >
                                  <Play className="w-3 h-3 fill-current" />
                                  <span>Watch</span>
                                </button>
                              )}
                            </div>
                          ))}
                        </div>
                      </div>
                    )
                  )}

                  <div className="pt-1 flex justify-end">
                    <button
                      type="button"
                      onClick={handleClose}
                      className="min-h-[42px] px-5 py-2 rounded-lg bg-white/10 hover:bg-white/15 text-xs font-semibold text-white cursor-pointer"
                    >
                      Done
                    </button>
                  </div>
                </div>
              )}

              {/* Active incoming transfer with full Xender/MovieBox queue list */}
              {progress &&
                (progress.stage === 'transferring' ||
                  progress.stage === 'verifying' ||
                  progress.stage === 'saving') && (
                  <div className="space-y-3 py-1">
                    {batchSummary && batchSummary.totalCount > 1 && (
                      <div className="p-2.5 rounded-xl bg-emerald-500/10 border border-white/[0.08] space-y-1.5">
                        <div className="flex items-center justify-between text-[11px] font-mono text-emerald-300/95">
                          <span>
                            Queue {batchSummary.completedCount}/{batchSummary.totalCount} · Overall{' '}
                            {batchSummary.overallPercent}%
                          </span>
                          <span>
                            {formatOfflineBytes(batchSummary.transferredBytes)} /{' '}
                            {formatOfflineBytes(batchSummary.totalBytes)}
                            {batchEtaText ? ` · ${batchEtaText}` : ''}
                          </span>
                        </div>
                        <div className="h-1.5 w-full rounded-full bg-white/10 overflow-hidden">
                          <div
                            className="h-full bg-emerald-400 transition-all duration-150"
                            style={{ width: `${batchSummary.overallPercent}%` }}
                          />
                        </div>
                      </div>
                    )}

                    {progress.episode && (
                      <div className="flex items-center gap-3 pb-3 border-b border-white/[0.06]">
                        <div className="w-11 h-16 rounded-md overflow-hidden bg-[#0F261E] shrink-0">
                          {activePosterUrl ? (
                            <img
                              src={activePosterUrl}
                              alt={progress.episode.animeTitle}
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
                            {progress.episode.animeTitle}
                          </p>
                          <p className="text-xs text-slate-300 truncate">
                            S{progress.episode.seasonNumber} · Ep {progress.episode.episodeNumber}
                            {progress.episode.episodeTitle
                              ? ` — ${progress.episode.episodeTitle}`
                              : ''}
                          </p>
                          <p className="text-[11px] font-mono text-slate-400">
                            {progress.episode.audioTrack.toUpperCase()} · {progress.episode.quality}
                          </p>
                        </div>
                      </div>
                    )}

                    <div className="flex items-center justify-between text-xs font-mono">
                      <span className="text-slate-300">
                        {progress.stage === 'verifying'
                          ? 'Verifying integrity...'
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
                      <span className="text-emerald-300">
                        {[speedText, etaText].filter(Boolean).join(' · ')}
                      </span>
                    </div>

                    {batchSummary && batchSummary.items.length > 1 && (
                      <div className="pt-2 border-t border-white/[0.06] space-y-1.5">
                        <p className="text-[11px] font-mono text-slate-400">
                          Incoming Queue ({batchSummary.items.length})
                        </p>
                        <div className="divide-y divide-white/[0.06] max-h-44 overflow-y-auto pr-1">
                          {batchSummary.items.map((item) => {
                            const savedMatch = receivedEpisodeById.get(item.episodeId);
                            const isCurrent = item.episodeId === progress.episode?.id;
                            return (
                              <div
                                key={item.transferId}
                                className="py-1.5 flex items-center justify-between gap-2 text-xs"
                              >
                                <div className="min-w-0 flex-1">
                                  <p className="font-semibold text-white truncate">
                                    {item.title}
                                  </p>
                                  <p className="text-[10px] font-mono text-slate-400 truncate">
                                    {item.subtitle} · {formatOfflineBytes(item.sizeBytes)}
                                  </p>
                                </div>
                                {savedMatch && onWatchOffline ? (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      handleClose();
                                      onWatchOffline(savedMatch);
                                    }}
                                    className="px-2.5 py-1 rounded bg-madder-600 hover:bg-madder-500 text-[11px] font-semibold text-white cursor-pointer shrink-0"
                                  >
                                    Watch
                                  </button>
                                ) : (
                                  <span
                                    className={`text-[10px] font-mono shrink-0 ${
                                      isCurrent || item.status === 'completed'
                                        ? 'text-emerald-300'
                                        : item.status === 'failed'
                                        ? 'text-amber-300'
                                        : 'text-slate-400'
                                    }`}
                                  >
                                    {isCurrent
                                      ? `${progress.percent}%`
                                      : formatQueueStatusLabel(item.status, item.skippedDuplicate)}
                                  </span>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                )}

              {progress?.stage === 'error' && (
                <div className="py-4 text-center space-y-3">
                  <AlertCircle className="w-9 h-9 text-amber-400 mx-auto" />
                  <p className="text-xs text-amber-300">{progress.errorMessage}</p>
                  <div className="flex flex-wrap items-center justify-center gap-2">
                    {lastScannedRawRef.current && (
                      <button
                        type="button"
                        onClick={() => startReceivingFromScan(lastScannedRawRef.current)}
                        className="min-h-[44px] inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-madder-600 hover:bg-madder-500 text-xs font-semibold text-white cursor-pointer"
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                        <span>Retry</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        stopControllers();
                        setAutoInitialDismissed(true);
                        handledAutoInitialRef.current = null;
                        lastScannedRawRef.current = '';
                        setProgress(null);
                        setCameraError('');
                      }}
                      className={`min-h-[44px] inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-semibold text-white cursor-pointer ${
                        lastScannedRawRef.current
                          ? 'bg-white/10 hover:bg-white/15'
                          : 'bg-madder-600 hover:bg-madder-500'
                      }`}
                    >
                      <Camera className="w-3.5 h-3.5" />
                      <span>Scan Again</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
