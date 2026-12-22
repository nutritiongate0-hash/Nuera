import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Lock,
  Maximize2,
  Minimize2,
  Pause,
  Play,
  ShieldCheck,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { useLanguage } from '../lib/i18n';
import { ResponsiveDriveFrame } from './ResponsiveDriveFrame';

interface ProtectedVideoPlayerProps {
  moduleId: string;
  moduleTitle: string;
  courseTitle: string;
  evidenceNotes?: string;
  studentFullName: string;
  studentUsername: string;
  mode: 'drive-api-stream' | 'drive-embed-fallback' | 'interactive-clinical-stream';
  streamUrl?: string;
  previewUrl?: string;
  authorizedEmail?: string | null;
}

type FrameAspect = 'landscape' | 'classic' | 'portrait';

export const ProtectedVideoPlayer: React.FC<ProtectedVideoPlayerProps> = ({
  moduleId,
  moduleTitle,
  courseTitle,
  evidenceNotes,
  studentFullName,
  studentUsername,
  mode,
  streamUrl,
  previewUrl,
  authorizedEmail,
}) => {
  const { t } = useLanguage();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const shieldHostRef = useRef<HTMLDivElement | null>(null);
  const shadowWatermarkRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const [isPlaying, setIsPlaying] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isPseudoFullscreen, setIsPseudoFullscreen] = useState(false);
  const [frameAspect, setFrameAspect] = useState<FrameAspect>('landscape');
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(180);
  const [tamperDetected, setTamperDetected] = useState(false);
  const [streamError, setStreamError] = useState<string | null>(null);
  const [watermarkPos, setWatermarkPos] = useState({ x: 16, y: 20 });

  const watermarkText = `${studentFullName} · ${studentUsername}`;

  // Move watermark position unpredictably every 10 seconds to defeat static cropping without distracting
  useEffect(() => {
    const move = () => {
      const nextX = 8 + Math.floor(Math.random() * 54);
      const nextY = 12 + Math.floor(Math.random() * 68);
      setWatermarkPos({ x: nextX, y: nextY });
    };
    const timer = window.setInterval(move, 10000);
    return () => window.clearInterval(timer);
  }, []);

  // Lock body scroll during pseudo-fullscreen on mobile
  useEffect(() => {
    if (!isPseudoFullscreen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [isPseudoFullscreen]);

  // Mount closed Shadow DOM watermark layer & anti-inspect-element integrity watchdog
  useEffect(() => {
    const container = containerRef.current;
    const host = shieldHostRef.current;
    if (!container || !host) return;

    let shadow: ShadowRoot | null = null;
    try {
      shadow = host.attachShadow({ mode: 'closed' });
    } catch {
      // Already attached in StrictMode remount
    }

    if (shadow) {
      const style = document.createElement('style');
      style.textContent = `
        :host {
          position: absolute !important;
          inset: 0 !important;
          pointer-events: none !important;
          z-index: 30 !important;
          overflow: hidden !important;
          user-select: none !important;
          display: block !important;
          visibility: visible !important;
          opacity: 1 !important;
        }
        .wm-layer {
          position: relative;
          width: 100%;
          height: 100%;
          overflow: hidden;
          user-select: none;
        }
        .wm-badge {
          position: absolute;
          padding: 3px 8px;
          border-radius: 5px;
          background: rgba(15, 23, 42, 0.16);
          border: 1px solid rgba(255, 255, 255, 0.08);
          color: rgba(255, 255, 255, 0.32);
          font-family: ui-monospace, SFMono-Regular, monospace;
          font-size: 11px;
          font-weight: 600;
          letter-spacing: 0.03em;
          text-shadow: 0 1px 2px rgba(0, 0, 0, 0.35);
          transition: top 1.4s ease-in-out, left 1.4s ease-in-out;
          white-space: nowrap;
        }
        .wm-diag {
          position: absolute;
          inset: -40%;
          display: flex;
          flex-wrap: wrap;
          gap: 56px;
          align-items: center;
          justify-content: center;
          transform: rotate(-22deg);
          opacity: 0.08;
          color: #ffffff;
          font-family: ui-monospace, SFMono-Regular, monospace;
          font-size: 12px;
          font-weight: 600;
          pointer-events: none;
        }
      `;
      const layer = document.createElement('div');
      layer.className = 'wm-layer';

      const diag = document.createElement('div');
      diag.className = 'wm-diag';
      for (let i = 0; i < 16; i++) {
        const span = document.createElement('span');
        span.textContent = watermarkText;
        diag.appendChild(span);
      }

      const floating = document.createElement('div');
      floating.className = 'wm-badge';
      floating.textContent = watermarkText;
      floating.style.left = `${watermarkPos.x}%`;
      floating.style.top = `${watermarkPos.y}%`;
      shadowWatermarkRef.current = floating;

      layer.appendChild(diag);
      layer.appendChild(floating);
      shadow.appendChild(style);
      shadow.appendChild(layer);
    }

    const verifyIntegrity = () => {
      const currentHost = shieldHostRef.current;
      if (!currentHost || !container.contains(currentHost)) {
        setTamperDetected(true);
        videoRef.current?.pause();
        setIsPlaying(false);
        return;
      }
      const hostRect = currentHost.getBoundingClientRect();
      const parentRect = container.getBoundingClientRect();
      const cs = window.getComputedStyle(currentHost);
      const hiddenOrShrunk =
        cs.display === 'none' ||
        cs.visibility === 'hidden' ||
        parseFloat(cs.opacity || '1') < 0.85 ||
        hostRect.width < parentRect.width * 0.85 ||
        hostRect.height < parentRect.height * 0.75;

      if (hiddenOrShrunk && parentRect.width > 100) {
        setTamperDetected(true);
        videoRef.current?.pause();
        setIsPlaying(false);
      }
    };

    const observer = new MutationObserver(() => {
      verifyIntegrity();
    });
    observer.observe(container, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['style', 'class', 'hidden'],
    });

    const interval = window.setInterval(verifyIntegrity, 600);
    return () => {
      observer.disconnect();
      window.clearInterval(interval);
    };
  }, [moduleId, watermarkText]);

  // Update moving badge inside closed shadow DOM
  useEffect(() => {
    if (shadowWatermarkRef.current) {
      shadowWatermarkRef.current.style.left = `${watermarkPos.x}%`;
      shadowWatermarkRef.current.style.top = `${watermarkPos.y}%`;
    }
  }, [watermarkPos]);

  // Pixel-composited Canvas Renderer (burns watermark directly into video pixel buffer)
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let rafId = 0;
    let simTimer = 0;

    const drawWrappedText = (
      text: string,
      x: number,
      startY: number,
      maxWidth: number,
      lineHeight: number,
      maxLines: number
    ) => {
      const words = text.split(' ');
      let line = '';
      let y = startY;
      let linesDrawn = 0;
      for (const word of words) {
        const test = line ? `${line} ${word}` : word;
        if (ctx.measureText(test).width > maxWidth && line) {
          ctx.fillText(line, x, y);
          linesDrawn += 1;
          if (linesDrawn >= maxLines) return y;
          line = word;
          y += lineHeight;
        } else {
          line = test;
        }
      }
      if (line && linesDrawn < maxLines) {
        ctx.fillText(line, x, y);
      }
      return y;
    };

    const drawFrame = () => {
      const w = canvas.width;
      const h = canvas.height;
      ctx.clearRect(0, 0, w, h);

      if (tamperDetected) {
        ctx.fillStyle = '#081C54';
        ctx.fillRect(0, 0, w, h);
        ctx.fillStyle = '#FFFFFF';
        ctx.font = 'bold 20px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('Playback Locked — Security Layer Interrupted', w / 2, h / 2);
        return;
      }

      const vid = videoRef.current;
      if (mode === 'drive-api-stream' && vid && vid.readyState >= 2) {
        ctx.fillStyle = '#020617';
        ctx.fillRect(0, 0, w, h);
        const vw = vid.videoWidth || w;
        const vh = vid.videoHeight || h;
        const scale = Math.min(w / vw, h / vh);
        const drawW = vw * scale;
        const drawH = vh * scale;
        const dx = (w - drawW) / 2;
        const dy = (h - drawH) / 2;
        ctx.drawImage(vid, dx, dy, drawW, drawH);
      } else if (mode === 'interactive-clinical-stream') {
        const grad = ctx.createLinearGradient(0, 0, w, h);
        grad.addColorStop(0, '#07163E');
        grad.addColorStop(0.55, '#0B2B5C');
        grad.addColorStop(1, '#083A4E');
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, w, h);

        ctx.strokeStyle = 'rgba(255,255,255,0.06)';
        ctx.lineWidth = 1;
        for (let gx = 0; gx < w; gx += 48) {
          ctx.beginPath();
          ctx.moveTo(gx, 0);
          ctx.lineTo(gx, h);
          ctx.stroke();
        }
        for (let gy = 0; gy < h; gy += 48) {
          ctx.beginPath();
          ctx.moveTo(0, gy);
          ctx.lineTo(w, gy);
          ctx.stroke();
        }

        const phase = currentTime * 1.4;
        ctx.strokeStyle = '#00E5D4';
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        for (let x = 48; x < w - 48; x += 6) {
          const norm = (x - 48) / (w - 96);
          const y =
            h * 0.72 +
            Math.sin(norm * 10 + phase) * 16 +
            Math.cos(norm * 22 - phase * 0.7) * 7;
          if (x === 48) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();

        ctx.fillStyle = 'rgba(0, 229, 212, 0.92)';
        ctx.font = '600 14px sans-serif';
        ctx.textAlign = 'left';
        ctx.fillText(courseTitle, 48, 60);

        ctx.fillStyle = '#FFFFFF';
        ctx.font = '700 28px sans-serif';
        const titleEndY = drawWrappedText(moduleTitle, 48, 102, w - 96, 36, 3);

        ctx.fillStyle = 'rgba(226, 232, 240, 0.85)';
        ctx.font = '400 15px sans-serif';
        const snippet = (evidenceNotes || 'Evidence-based clinical nutrition briefing').slice(0, 180);
        drawWrappedText(snippet, 48, titleEndY + 34, w - 96, 22, 3);

        ctx.fillStyle = 'rgba(255,255,255,0.62)';
        ctx.font = '500 12px monospace';
        ctx.fillText('Attach Google Drive video in Course Studio to stream lecture recording', 48, h - 58);
      }

      // Burn moving student forensic watermark directly into the canvas pixel buffer
      const px = (watermarkPos.x / 100) * (w - 260) + 18;
      const py = (watermarkPos.y / 100) * (h - 70) + 28;
      ctx.save();
      ctx.fillStyle = 'rgba(255, 255, 255, 0.14)';
      ctx.font = '600 13px monospace';
      ctx.textAlign = 'left';
      ctx.fillText(watermarkText, px, py);
      ctx.restore();

      if (isPlaying) {
        rafId = window.requestAnimationFrame(drawFrame);
      }
    };

    drawFrame();

    if (mode === 'interactive-clinical-stream' && isPlaying && !tamperDetected) {
      simTimer = window.setInterval(() => {
        setCurrentTime((prev) => (prev + 1 >= duration ? 0 : prev + 1));
      }, 1000);
    }

    return () => {
      window.cancelAnimationFrame(rafId);
      window.clearInterval(simTimer);
    };
  }, [mode, isPlaying, currentTime, duration, moduleTitle, courseTitle, evidenceNotes, tamperDetected, watermarkPos, watermarkText]);

  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsPseudoFullscreen(false);
        return;
      }

      const keyLower = (e.key || '').toLowerCase();
      const code = e.code || '';
      const isF12 = e.key === 'F12' || e.keyCode === 123 || code === 'F12';
      const isDevToolsChord =
        ((e.ctrlKey || e.metaKey) &&
          (e.shiftKey || e.altKey) &&
          (keyLower === 'i' ||
            keyLower === 'j' ||
            keyLower === 'c' ||
            keyLower === 'k' ||
            code === 'KeyI' ||
            code === 'KeyJ' ||
            code === 'KeyC' ||
            code === 'KeyK')) ||
        ((e.ctrlKey || e.metaKey) &&
          (keyLower === 'u' || keyLower === 's' || code === 'KeyU' || code === 'KeyS'));

      if (isF12 || isDevToolsChord) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    document.addEventListener('fullscreenchange', onFsChange);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('fullscreenchange', onFsChange);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, []);

  const togglePlay = async () => {
    if (tamperDetected) return;
    const vid = videoRef.current;
    if (mode === 'drive-api-stream' && vid) {
      try {
        if (vid.paused) {
          await vid.play();
          setIsPlaying(true);
        } else {
          vid.pause();
          setIsPlaying(false);
        }
      } catch {
        setStreamError(t.streamErrorStart);
      }
    } else {
      setIsPlaying((p) => !p);
    }
  };

  const toggleMute = () => {
    if (videoRef.current) {
      videoRef.current.muted = !isMuted;
    }
    setIsMuted((m) => !m);
  };

  const handleSeek = (e: React.ChangeEvent<HTMLInputElement>) => {
    const next = Number(e.target.value);
    setCurrentTime(next);
    if (videoRef.current && mode === 'drive-api-stream') {
      videoRef.current.currentTime = next;
    }
  };

  const toggleFullscreen = async () => {
    if (isPseudoFullscreen) {
      setIsPseudoFullscreen(false);
      return;
    }
    const el = containerRef.current;
    if (!el) return;
    const isNarrowMobile = typeof window !== 'undefined' && window.innerWidth < 768;
    if (!document.fullscreenElement) {
      if (!isNarrowMobile && typeof el.requestFullscreen === 'function') {
        try {
          await el.requestFullscreen();
          return;
        } catch {
          // Fall through to full-viewport mode when native Fullscreen API is unavailable
        }
      }
      setIsPseudoFullscreen(true);
    } else {
      await document.exitFullscreen?.();
    }
  };

  const formatTime = (sec: number) => {
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  };

  const activeFullscreen = isFullscreen || isPseudoFullscreen;

  const frameAspectClass =
    frameAspect === 'portrait'
      ? 'w-full max-w-[380px] mx-auto aspect-[3/4] max-h-[70dvh] rounded-xl border'
      : frameAspect === 'classic'
        ? '-mx-4 sm:mx-0 w-[calc(100%+2rem)] sm:w-full aspect-[4/3] rounded-none sm:rounded-xl border-y sm:border'
        : '-mx-4 sm:mx-0 w-[calc(100%+2rem)] sm:w-full aspect-video rounded-none sm:rounded-xl border-y sm:border';

  const virtualDimensions =
    frameAspect === 'portrait'
      ? { width: 540, height: 720 }
      : frameAspect === 'classic'
        ? { width: 640, height: 480 }
        : { width: 640, height: 360 };

  return (
    <div className="space-y-2.5">
      <div
        ref={containerRef}
        dir="ltr"
        onContextMenu={(e) => e.preventDefault()}
        onDragStart={(e) => e.preventDefault()}
        className={
          isPseudoFullscreen
            ? 'fixed inset-0 z-[9999] w-full h-[100dvh] overflow-hidden bg-slate-950 select-none flex flex-col'
            : isFullscreen
              ? 'relative w-full h-full overflow-hidden bg-slate-950 select-none'
              : `relative ${frameAspectClass} overflow-hidden bg-slate-950 border-slate-800 select-none`
        }
      >
        {isPseudoFullscreen && (
          <div className="relative z-40 flex items-center justify-between gap-3 px-3 py-2 bg-slate-950/95 border-b border-white/10 shrink-0">
            <span className="text-xs font-semibold text-white truncate">{moduleTitle}</span>
            <button
              type="button"
              onClick={toggleFullscreen}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 px-3 py-1.5 min-h-[36px] text-xs font-semibold text-white border border-white/20 shrink-0 cursor-pointer"
            >
              <Minimize2 className="w-3.5 h-3.5" />
              <span>{t.exitFullscreenAria}</span>
            </button>
          </div>
        )}

        <div className={isPseudoFullscreen ? 'relative flex-1 w-full overflow-hidden' : 'absolute inset-0 w-full h-full overflow-hidden'}>
          {/* Mode 1: Direct Drive API Stream via offscreen video -> pixel-composited canvas */}
          {mode === 'drive-api-stream' && streamUrl && (
            <video
              ref={videoRef}
              src={streamUrl}
              playsInline
              muted={isMuted}
              controlsList="nodownload noplaybackrate"
              disablePictureInPicture
              disableRemotePlayback
              onLoadedMetadata={(e) => {
                const d = e.currentTarget.duration;
                if (Number.isFinite(d) && d > 0) setDuration(Math.floor(d));
              }}
              onTimeUpdate={(e) => setCurrentTime(Math.floor(e.currentTarget.currentTime))}
              onEnded={() => setIsPlaying(false)}
              onError={() => setStreamError(t.streamErrorUnavail)}
              className="hidden"
            />
          )}

          {/* Mode 2: Drive Embed Fallback (virtually scaled on mobile so Drive never expands or crops controls) */}
          {mode === 'drive-embed-fallback' && previewUrl ? (
            <div className="absolute inset-0 w-full h-full overflow-hidden bg-slate-950">
              <ResponsiveDriveFrame
                src={previewUrl}
                title={moduleTitle}
                virtualWidth={virtualDimensions.width}
                virtualHeight={virtualDimensions.height}
                sandbox="allow-scripts allow-same-origin"
                blockPopout
                popoutTitle={t.popoutDisabledTitle}
                onToggleFullscreen={toggleFullscreen}
                isFullscreenActive={activeFullscreen}
                fullscreenAriaLabel={activeFullscreen ? t.exitFullscreenAria : t.enterFullscreenAria}
              />
            </div>
          ) : (
            <canvas
              ref={canvasRef}
              width={960}
              height={540}
              onClick={togglePlay}
              className="absolute inset-0 w-full h-full object-contain cursor-pointer block"
            />
          )}
        </div>

        {/* Closed Shadow DOM Forensic Watermark Overlay */}
        <div ref={shieldHostRef} aria-hidden="true" className="absolute inset-0 z-30 pointer-events-none" />

        {/* Tamper-Lock Screen */}
        {tamperDetected && (
          <div className="absolute inset-0 z-40 flex flex-col items-center justify-center bg-slate-950/95 p-6 text-center text-white">
            <AlertTriangle className="w-10 h-10 text-amber-400 mb-3" />
            <h4 className="text-base font-bold">{t.playbackSuspended}</h4>
            <p className="mt-1.5 max-w-md text-xs text-slate-300 leading-relaxed">{t.playbackSuspendedDesc}</p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="mt-4 rounded-lg bg-teal-600 px-4 py-2 min-h-[40px] text-xs font-semibold text-white hover:bg-teal-500 cursor-pointer"
            >
              {t.restoreProtectedSession}
            </button>
          </div>
        )}

        {streamError && (
          <div className="absolute top-3 left-3 right-3 z-40 rounded-lg bg-rose-950/90 border border-rose-700 px-3.5 py-2 text-xs text-rose-100">
            {streamError}
          </div>
        )}

        {/* Custom Protected Control Bar (hidden for Drive embed which uses its own bar) */}
        {mode !== 'drive-embed-fallback' && !tamperDetected && (
          <div className="absolute bottom-0 inset-x-0 z-30 bg-gradient-to-t from-slate-950/95 via-slate-950/60 to-transparent px-2.5 sm:px-4 pt-6 sm:pt-8 pb-2 sm:pb-3">
            <div className="flex items-center gap-1.5 sm:gap-3 min-w-0">
              <button
                type="button"
                onClick={togglePlay}
                className="flex h-9 w-9 items-center justify-center rounded-lg bg-teal-500 text-slate-950 hover:bg-teal-400 transition shrink-0 cursor-pointer"
                aria-label={isPlaying ? t.pauseVideoAria : t.playVideoAria}
              >
                {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 ml-0.5" />}
              </button>

              <input
                type="range"
                min={0}
                max={duration || 100}
                value={currentTime}
                onChange={handleSeek}
                aria-label={t.seekTimelineAria}
                className="flex-1 min-w-0 w-full h-1.5 accent-teal-400 cursor-pointer"
              />

              <span className="font-mono-num text-[11px] sm:text-xs text-slate-200 whitespace-nowrap shrink-0">
                {formatTime(currentTime)} / {formatTime(duration)}
              </span>

              <button
                type="button"
                onClick={toggleMute}
                className="p-2 text-slate-200 hover:text-white shrink-0 cursor-pointer"
                aria-label={isMuted ? t.unmuteAudioAria : t.muteAudioAria}
              >
                {isMuted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
              </button>

              <button
                type="button"
                onClick={toggleFullscreen}
                className="p-2 text-slate-200 hover:text-white shrink-0 cursor-pointer"
                aria-label={activeFullscreen ? t.exitFullscreenAria : t.enterFullscreenAria}
              >
                {activeFullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Mobile Frame Fit & Quick Fullscreen Controls */}
      {!activeFullscreen && mode === 'drive-embed-fallback' && (
        <div className="flex flex-wrap items-center justify-between gap-2 px-1">
          <div className="inline-flex items-center gap-1 p-1 rounded-lg border nuera-glass-subtle">
            <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400 px-2 hidden sm:inline">
              {t.videoFrameLabel}
            </span>
            {(
              [
                { id: 'landscape', label: t.frameLandscape },
                { id: 'classic', label: t.frameClassic },
                { id: 'portrait', label: t.framePortrait },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setFrameAspect(opt.id)}
                className={`px-2.5 py-1 min-h-[30px] text-[11px] font-semibold rounded-md transition whitespace-nowrap shrink-0 cursor-pointer ${
                  frameAspect === opt.id
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={toggleFullscreen}
            className="inline-flex items-center gap-1.5 rounded-lg border nuera-glass-subtle px-3 py-1.5 min-h-[34px] text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-white/80 dark:hover:bg-slate-800/80 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Maximize2 className="w-3.5 h-3.5 shrink-0" />
            <span>{t.fullscreenBtnLabel}</span>
          </button>
        </div>
      )}

      {/* Security & Non-Downloadable Notice */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-400 px-1">
        <span className="inline-flex items-center gap-1.5 min-w-0 break-words">
          <ShieldCheck className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400 shrink-0" />
          <span className="min-w-0 break-words">
            {t.watermarkNotice(studentFullName, studentUsername)}
            {authorizedEmail ? ` · ${t.restrictedDriveAuthorizedFor(authorizedEmail)}` : ''}
          </span>
        </span>
        <span className="inline-flex items-center gap-1.5 min-w-0">
          <Lock className="w-3.5 h-3.5 shrink-0" />
          <span>{t.captureProtectionNotice}</span>
        </span>
      </div>
    </div>
  );
};
