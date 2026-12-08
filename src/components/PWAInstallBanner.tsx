import React, { useState } from 'react';
import { Download, Share, Smartphone, WifiOff, X } from 'lucide-react';
import { useOnlineStatus, usePWAInstall } from '../hooks/usePWAInstall.ts';

interface PWAInstallButtonProps {
  compact?: boolean;
}

export function PWAInstallButton({ compact = false }: PWAInstallButtonProps) {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);

  if (isInstalled) {
    return null;
  }

  async function handlePress() {
    if (isInstallable) {
      await install();
      return;
    }
    setShowGuide(true);
  }

  return (
    <>
      <button
        type="button"
        onClick={handlePress}
        className={`inline-flex items-center justify-center gap-1.5 rounded-xl font-medium transition-transform active:scale-[0.98] whitespace-nowrap shrink-0 ${
          compact
            ? 'min-h-[44px] px-3 text-xs border border-[#d4c4b0] bg-[#faf5ee] text-[#1c1917] hover:bg-[#e7dac9]'
            : 'min-h-[44px] px-4 py-2 text-xs bg-[#141210] text-[#b6ff2e] hover:bg-[#2a2521]'
        }`}
      >
        {isInstallable ? (
          <Download className="h-4 w-4 shrink-0" />
        ) : (
          <Smartphone className="h-4 w-4 shrink-0 text-[#c15334]" />
        )}
        <span>{isInstallable ? 'Install App' : isIOS ? 'Add to Home' : 'Install Mobile App'}</span>
      </button>

      {showGuide && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-[#141210]/60 backdrop-blur-xs p-0 sm:p-4"
          onClick={() => setShowGuide(false)}
        >
          <div
            className="w-full sm:max-w-sm rounded-t-3xl sm:rounded-2xl bg-[#faf5ee] border-t sm:border border-[#d4c4b0] p-6 pb-8 sm:pb-6 text-[#1c1917] shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="w-10 h-1.5 rounded-full bg-[#d4c4b0] mx-auto mb-4 sm:hidden" />

            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="font-display text-lg font-bold text-[#1c1917]">
                  Install AI Squat Analysis
                </h3>
                <p className="text-xs text-[#5c534a] mt-0.5">
                  Run full-screen from your home screen with offline shell caching
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowGuide(false)}
                aria-label="Close install instructions"
                className="min-h-[44px] min-w-[44px] -mr-2 -mt-2 flex items-center justify-center rounded-xl text-[#5c534a] hover:text-[#1c1917]"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {isIOS ? (
              <ol className="mt-4 space-y-3 text-sm text-[#4a423b]">
                <li className="flex items-start gap-2.5">
                  <span className="font-mono text-xs font-semibold text-[#9f3e23] mt-0.5">01.</span>
                  <span>
                    Tap the <strong className="text-[#1c1917] inline-flex items-center gap-1">Share <Share className="h-3.5 w-3.5 inline" /></strong> button in Safari&apos;s toolbar.
                  </span>
                </li>
                <li className="flex items-start gap-2.5">
                  <span className="font-mono text-xs font-semibold text-[#9f3e23] mt-0.5">02.</span>
                  <span>
                    Scroll down and tap <strong className="text-[#1c1917]">Add to Home Screen</strong>.
                  </span>
                </li>
                <li className="flex items-start gap-2.5">
                  <span className="font-mono text-xs font-semibold text-[#9f3e23] mt-0.5">03.</span>
                  <span>
                    Launch <strong className="text-[#1c1917]">AI Squat Analysis</strong> directly from your home screen.
                  </span>
                </li>
              </ol>
            ) : (
              <ol className="mt-4 space-y-3 text-sm text-[#4a423b]">
                <li className="flex items-start gap-2.5">
                  <span className="font-mono text-xs font-semibold text-[#9f3e23] mt-0.5">01.</span>
                  <span>Open your browser menu (three dots) in Chrome, Edge, or Brave.</span>
                </li>
                <li className="flex items-start gap-2.5">
                  <span className="font-mono text-xs font-semibold text-[#9f3e23] mt-0.5">02.</span>
                  <span>
                    Tap <strong className="text-[#1c1917]">Install app</strong> or{' '}
                    <strong className="text-[#1c1917]">Add to Home screen</strong>.
                  </span>
                </li>
              </ol>
            )}

            <button
              type="button"
              onClick={() => setShowGuide(false)}
              className="mt-6 w-full min-h-[48px] rounded-xl bg-[#141210] text-sm font-medium text-[#b6ff2e] active:scale-[0.98] transition-transform"
            >
              Got It
            </button>
          </div>
        </div>
      )}
    </>
  );
}

export function OfflineIndicator() {
  const isOnline = useOnlineStatus();
  if (isOnline) return null;

  return (
    <div
      role="status"
      className="fixed bottom-20 md:bottom-4 left-4 right-4 md:right-auto z-50 flex items-center gap-2 rounded-xl bg-[#141210] border border-[#c15334] px-3.5 py-2.5 text-xs font-mono text-[#f2e8dc] shadow-lg"
    >
      <WifiOff className="h-4 w-4 text-[#c15334] shrink-0" />
      <span>Offline mode · Cached app shell active; reconnect to sync analyses.</span>
    </div>
  );
}
