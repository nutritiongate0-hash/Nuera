import React, { useLayoutEffect, useRef, useState } from 'react';
import { Maximize2, Minimize2 } from 'lucide-react';

interface ResponsiveDriveFrameProps {
  src: string;
  title: string;
  virtualWidth?: number;
  virtualHeight?: number;
  sandbox?: string;
  blockPopout?: boolean;
  popoutTitle?: string;
  onToggleFullscreen?: () => void;
  isFullscreenActive?: boolean;
  fullscreenAriaLabel?: string;
}

/**
 * Renders a Google Drive `/preview` iframe inside a strictly bounded viewport.
 * On narrow mobile viewports (< virtualWidth), Drive's viewer expands past small
 * container widths/heights and gets clipped by mobile WebKit/Chrome. Scaling a
 * standard virtual desktop/tablet frame (e.g. 640x360) to fit the measured stage
 * guarantees the full video and player controls stay uncropped.
 */
export const ResponsiveDriveFrame: React.FC<ResponsiveDriveFrameProps> = ({
  src,
  title,
  virtualWidth = 640,
  virtualHeight = 360,
  sandbox,
  blockPopout = false,
  popoutTitle,
  onToggleFullscreen,
  isFullscreenActive = false,
  fullscreenAriaLabel,
}) => {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [stageSize, setStageSize] = useState({ width: 0, height: 0 });

  useLayoutEffect(() => {
    const el = stageRef.current;
    if (!el) return;

    const updateSize = () => {
      const rect = el.getBoundingClientRect();
      const nextW = Math.round(rect.width);
      const nextH = Math.round(rect.height);
      setStageSize((prev) => (prev.width === nextW && prev.height === nextH ? prev : { width: nextW, height: nextH }));
    };

    updateSize();

    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(updateSize);
      ro.observe(el);
      return () => ro.disconnect();
    }

    window.addEventListener('resize', updateSize);
    return () => window.removeEventListener('resize', updateSize);
  }, []);

  const hasMeasured = stageSize.width > 0 && stageSize.height > 0;
  const needsScale =
    hasMeasured && (stageSize.width < virtualWidth || stageSize.height < virtualHeight);
  const scale = needsScale
    ? Math.min(stageSize.width / virtualWidth, stageSize.height / virtualHeight)
    : 1;
  const scaledWidth = needsScale ? Math.max(1, Math.floor(virtualWidth * scale)) : stageSize.width;
  const scaledHeight = needsScale ? Math.max(1, Math.floor(virtualHeight * scale)) : stageSize.height;

  const overlays = (
    <>
      {blockPopout && (
        <div
          className="absolute top-0 right-0 w-14 h-14 z-20 cursor-not-allowed"
          title={popoutTitle}
          onClick={(e) => e.stopPropagation()}
        />
      )}
      {onToggleFullscreen && (
        <button
          type="button"
          onClick={onToggleFullscreen}
          className="absolute bottom-[23px] right-[38px] z-30 flex items-center justify-center w-11 h-11 rounded-full bg-[#131314] hover:bg-[#26272b] text-white/95 hover:text-white ring-1 ring-white/10 transition cursor-pointer"
          aria-label={fullscreenAriaLabel}
          title={fullscreenAriaLabel}
        >
          {isFullscreenActive ? <Minimize2 className="w-5 h-5" /> : <Maximize2 className="w-5 h-5" />}
        </button>
      )}
    </>
  );

  return (
    <div
      ref={stageRef}
      dir="ltr"
      className="absolute inset-0 w-full h-full overflow-hidden flex items-center justify-center bg-slate-950"
    >
      {needsScale ? (
        <div
          style={{
            width: `${scaledWidth}px`,
            height: `${scaledHeight}px`,
            position: 'relative',
            overflow: 'hidden',
            flexShrink: 0,
          }}
        >
          <div
            style={{
              width: `${virtualWidth}px`,
              height: `${virtualHeight}px`,
              transform: `scale(${scale})`,
              transformOrigin: 'top left',
              position: 'absolute',
              top: 0,
              left: 0,
              overflow: 'hidden',
              contain: 'strict',
            }}
          >
            <iframe
              src={src}
              title={title}
              width={virtualWidth}
              height={virtualHeight}
              scrolling="no"
              style={{
                width: `${virtualWidth}px`,
                height: `${virtualHeight}px`,
                minWidth: 0,
                minHeight: 0,
                maxWidth: `${virtualWidth}px`,
                maxHeight: `${virtualHeight}px`,
                border: 0,
                display: 'block',
                overflow: 'hidden',
              }}
              allow="autoplay; encrypted-media; fullscreen"
              sandbox={sandbox}
            />
            {overlays}
          </div>
        </div>
      ) : (
        <div className="relative w-full h-full overflow-hidden" style={{ contain: 'strict' }}>
          <iframe
            src={src}
            title={title}
            scrolling="no"
            style={{
              width: '100%',
              height: '100%',
              minWidth: 0,
              minHeight: 0,
              maxWidth: '100%',
              maxHeight: '100%',
              border: 0,
              display: 'block',
              overflow: 'hidden',
            }}
            allow="autoplay; encrypted-media; fullscreen"
            sandbox={sandbox}
          />
          {overlays}
        </div>
      )}
    </div>
  );
};
