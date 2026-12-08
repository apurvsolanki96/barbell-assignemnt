import React, { useEffect, useState } from 'react';
import { signInWithPopup } from 'firebase/auth';
import { ArrowRight, Check, KeyRound, Mail, ShieldAlert, Video } from 'lucide-react';
import { apiClient, setAuthToken, type UserProfile } from '../lib/apiClient.ts';
import { auth, googleAuthProvider } from '../lib/firebase.ts';
import { PWAInstallButton } from './PWAInstallBanner.tsx';

interface LandingPageProps {
  onAuthenticated: (profile: UserProfile) => void;
  sessionNotice?: string | null;
}

const ASSESSMENT_MODEL_ROWS = [
  {
    criterion: 'Squat depth',
    feasibility: 'Assessable when hip crease and top of patella are visible',
    evidence: 'Bottom frame hip & knee/patella landmarks',
    source: 'Reference p.2 / Fig. 2-1; p.15',
  },
  {
    criterion: 'Bar over midfoot / path',
    feasibility: 'Assessable when barbell and full foot remain visible',
    evidence: 'Bar center and estimated midfoot across rep',
    source: 'Reference pp.8-11 / Figs. 2-3 to 2-5',
  },
  {
    criterion: 'Back angle',
    feasibility: 'Contextual observation; no arbitrary universal cutoff',
    evidence: 'Shoulder-to-hip torso plane vs horizontal floor',
    source: 'Reference pp.9-11; pp.22-23',
  },
  {
    criterion: 'Hip drive',
    feasibility: 'Partially assessable from ascent timing; uncertainty shown',
    evidence: 'Bottom-to-ascent hip & torso trajectory',
    source: 'Reference pp.22-23',
  },
  {
    criterion: 'Feet flat',
    feasibility: 'Conditional when full heel, forefoot, and floor are visible',
    evidence: 'Heel & forefoot vertical shift vs floor proxy',
    source: 'Reference p.22',
  },
  {
    criterion: 'Stance width & toe angle',
    feasibility: 'Not observable from pure side view (Cannot assess)',
    evidence: 'Requires frontal or overhead geometry',
    source: 'Reference pp.14, 19-20',
  },
  {
    criterion: 'Knees parallel to feet',
    feasibility: 'Not observable from pure side view (Cannot assess)',
    evidence: 'Requires frontal or 45-degree oblique view',
    source: 'Reference pp.14, 22-23',
  },
  {
    criterion: 'Eye gaze',
    feasibility: 'Usually unresolvable in ordinary gym video (Cannot assess)',
    evidence: 'Visible face/eye orientation at high resolution',
    source: 'Reference pp.23-26',
  },
];

export function LandingPage({ onAuthenticated, sessionNotice }: LandingPageProps) {
  const [email, setEmail] = useState('');
  const [privacyAccepted, setPrivacyAccepted] = useState(false);
  const [step, setStep] = useState<'email' | 'otp'>('email');
  const [otpCode, setOtpCode] = useState('');
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);
  const [previewCode, setPreviewCode] = useState<string | null>(null);
  const [cooldownSec, setCooldownSec] = useState(0);
  const [heroImgFailed, setHeroImgFailed] = useState(false);
  const [guideImgFailed, setGuideImgFailed] = useState(false);

  useEffect(() => {
    if (cooldownSec <= 0) return;
    const timer = window.setInterval(() => {
      setCooldownSec((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [cooldownSec]);

  async function handleRequestOtp(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    setInfoMsg(null);

    if (!email.trim()) {
      setErrorMsg('Enter your email address to receive a one-time verification code.');
      return;
    }
    if (!privacyAccepted) {
      setErrorMsg('Confirm the privacy and private video retention notice before continuing.');
      return;
    }

    setLoading(true);
    try {
      const resp = await apiClient.requestOtp(email.trim(), true);
      setStep('otp');
      setCooldownSec(resp.cooldownSeconds);
      setInfoMsg(resp.message);
      setPreviewCode(resp.deliveryMode === 'prototype_preview' && resp.previewCode ? resp.previewCode : null);
    } catch (err) {
      const apiErr = err as Error & { retryAfterSeconds?: number };
      if (apiErr.retryAfterSeconds) {
        setCooldownSec(apiErr.retryAfterSeconds);
      }
      setErrorMsg(apiErr.message || 'Unable to send verification code.');
    } finally {
      setLoading(false);
    }
  }

  async function handleVerifyOtp(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg(null);

    if (!/^\d{6}$/.test(otpCode.trim())) {
      setErrorMsg('Enter the 6-digit numeric verification code.');
      return;
    }

    setLoading(true);
    try {
      const resp = await apiClient.verifyOtp(email.trim(), otpCode.trim());
      setAuthToken(resp.token);
      setPreviewCode(null);
      onAuthenticated(resp.profile);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Verification failed.');
    } finally {
      setLoading(false);
    }
  }

  async function handleResendOtp() {
    if (cooldownSec > 0 || loading) return;
    setErrorMsg(null);
    setLoading(true);
    try {
      const resp = await apiClient.requestOtp(email.trim(), true);
      setCooldownSec(resp.cooldownSeconds);
      setInfoMsg('A fresh 6-digit single-use verification code has been issued.');
      setPreviewCode(resp.deliveryMode === 'prototype_preview' && resp.previewCode ? resp.previewCode : null);
      setOtpCode('');
    } catch (err) {
      const apiErr = err as Error & { retryAfterSeconds?: number };
      if (apiErr.retryAfterSeconds) setCooldownSec(apiErr.retryAfterSeconds);
      setErrorMsg(apiErr.message || 'Unable to resend code.');
    } finally {
      setLoading(false);
    }
  }

  async function handleGoogleFallbackSignIn() {
    setErrorMsg(null);
    if (!privacyAccepted) {
      setErrorMsg('Accept the privacy notice below before signing in.');
      return;
    }
    setLoading(true);
    try {
      const result = await signInWithPopup(auth, googleAuthProvider);
      const idToken = await result.user.getIdToken();
      setAuthToken(idToken);
      const { profile } = await apiClient.getMe();
      onAuthenticated(profile);
    } catch (err) {
      setAuthToken(null);
      setErrorMsg(err instanceof Error ? err.message : 'Google sign-in was cancelled or failed.');
    } finally {
      setLoading(false);
    }
  }

  function scrollToAuth() {
    document.getElementById('verify-access')?.scrollIntoView({ behavior: 'smooth' });
  }

  return (
    <div className="min-h-screen bg-[#f2e8dc] text-[#1c1917]">
      {/* Strict 3-Zone Top Bar Contract (compact h-14 on mobile) */}
      <header className="sticky top-0 z-30 border-b border-[#d4c4b0] bg-[#f2e8dc]/95 backdrop-blur-md pt-safe">
        <div className="mx-auto flex h-14 md:h-auto max-w-[1320px] items-center justify-between gap-4 md:gap-8 px-4 sm:px-6 md:py-4">
          <a
            href="#top"
            className="inline-flex items-center gap-2.5 font-display text-lg sm:text-xl font-bold tracking-tight text-[#1c1917] whitespace-nowrap shrink-0"
          >
            <img
              src="/assets/aistudio/image_e6888b8b.png"
              alt="AI Squat Analysis logo"
              referrerPolicy="no-referrer"
              className="h-8 w-8 rounded-md object-cover object-top mix-blend-multiply shrink-0"
            />
            <span>AI Squat Analysis</span>
          </a>

          <nav className="hidden md:flex items-center gap-7 text-sm font-medium text-[#5c534a]">
            <a href="#recording-guide" className="hover:text-[#1c1917] transition-colors whitespace-nowrap shrink-0">
              Recording Guide
            </a>
            <a href="#assessment-model" className="hover:text-[#1c1917] transition-colors whitespace-nowrap shrink-0">
              Assessment Model
            </a>
            <a href="#limitations" className="hover:text-[#1c1917] transition-colors whitespace-nowrap shrink-0">
              Limitations
            </a>
            <a href="#verify-access" className="hover:text-[#1c1917] transition-colors whitespace-nowrap shrink-0">
              Sign In
            </a>
          </nav>

          <div className="shrink-0">
            <button
              type="button"
              onClick={scrollToAuth}
              className="min-h-[40px] md:min-h-[36px] px-4 py-2 text-xs sm:text-sm font-medium rounded-xl md:rounded-md bg-[#141210] text-[#b6ff2e] hover:bg-[#2a2521] active:scale-[0.98] transition-transform whitespace-nowrap shrink-0"
            >
              Start Assessment
            </button>
          </div>
        </div>
      </header>

      <main id="top" className="mx-auto max-w-[1320px] px-6">
        {sessionNotice && (
          <div className="mt-6 rounded-md border border-[#c15334]/40 bg-[#faf5ee] px-4 py-3 text-sm text-[#9f3e23]">
            {sessionNotice}
          </div>
        )}

        {/* Hero Split Section */}
        <section className="grid grid-cols-1 lg:grid-cols-12 gap-10 py-12 lg:py-16 items-stretch border-b border-[#d4c4b0]">
          <div className="lg:col-span-6 flex flex-col justify-between gap-8">
            <div className="space-y-5">
              <div className="flex flex-wrap items-center gap-2 text-xs font-mono text-[#5c534a]">
                <span>Side-View Barbell Squat</span>
                <span aria-hidden="true">·</span>
                <span>Deterministic Rule Engine</span>
                <span aria-hidden="true">·</span>
                <span>Citation-Backed Evidence</span>
              </div>

              <h1 className="font-display text-4xl sm:text-5xl font-bold tracking-tight text-[#1c1917] leading-[1.08] max-w-xl">
                Evidence-grounded squat assessment, never guessed coaching.
              </h1>

              <p className="text-base text-[#4a423b] leading-relaxed max-w-[60ch]">
                Upload or record a side-view barbell squat clip to detect repetitions, inspect
                tracked pose landmarks and barbell path overlays, and review per-rep conclusions
                strictly cited to the supplied squat reference. When evidence is missing or
                occluded, AI Squat Analysis reports <strong className="font-semibold text-[#1c1917]">Cannot assess</strong> instead of inventing a pass or fail.
              </p>

              <div className="flex flex-wrap items-center gap-3 pt-1">
                <PWAInstallButton />
              </div>
            </div>

            {/* Passwordless Email OTP Gate */}
            <div
              id="verify-access"
              className="rounded-2xl md:rounded-lg border border-[#d4c4b0] bg-[#faf5ee] p-5 sm:p-6"
            >
              <div className="flex items-center justify-between gap-4 pb-4 border-b border-[#e7dac9]">
                <div>
                  <h2 className="font-display text-lg font-semibold text-[#1c1917]">
                    Verify email to open workspace
                  </h2>
                  <p className="text-xs text-[#5c534a] mt-0.5">
                    Passwordless 6-digit single-use OTP · Private user-owned history
                  </p>
                </div>
                <KeyRound className="h-5 w-5 text-[#c15334] shrink-0" aria-hidden="true" />
              </div>

              {errorMsg && (
                <div
                  role="alert"
                  className="mt-4 rounded-md border border-[#c15334]/40 bg-[#c15334]/10 px-3.5 py-2.5 text-sm text-[#9f3e23]"
                >
                  {errorMsg}
                </div>
              )}

              {infoMsg && (
                <div className="mt-4 rounded-md border border-[#d4c4b0] bg-[#f2e8dc] px-3.5 py-2.5 text-sm text-[#1c1917]">
                  {infoMsg}
                </div>
              )}

              {previewCode && step === 'otp' && (
                <div className="mt-3 rounded-md bg-[#141210] px-4 py-3 text-[#f2e8dc]">
                  <div className="flex items-center justify-between gap-4">
                    <div>
                      <p className="text-xs font-mono text-[#b6ff2e]">
                        Prototype Preview Inbox (no external SMTP configured)
                      </p>
                      <p className="text-xs text-[#d4c4b0] mt-0.5">
                        Single-use code for {email} · Expires in 10 min · Never logged or stored in DB
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setOtpCode(previewCode)}
                      className="px-3 py-1.5 rounded bg-[#b6ff2e] text-[#141210] font-mono text-sm font-semibold tracking-widest hover:bg-[#c8ff62] transition-colors whitespace-nowrap shrink-0"
                      title="Fill verification code"
                    >
                      {previewCode}
                    </button>
                  </div>
                </div>
              )}

              {step === 'email' ? (
                <form onSubmit={handleRequestOtp} className="mt-5 space-y-4">
                  <div>
                    <label htmlFor="otp-email" className="block text-sm font-medium text-[#1c1917] mb-1.5">
                      Email address
                    </label>
                    <div className="relative">
                      <Mail className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-[#5c534a]" />
                      <input
                        id="otp-email"
                        type="email"
                        required
                        autoComplete="email"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        placeholder="lifter@example.com"
                        className="w-full rounded-md border border-[#d4c4b0] bg-white pl-10 pr-3.5 py-2.5 text-sm text-[#1c1917] placeholder:text-[#8c8075] focus:border-[#c15334] focus:outline-none"
                      />
                    </div>
                  </div>

                  <label className="flex items-start gap-2.5 text-xs text-[#4a423b] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={privacyAccepted}
                      onChange={(e) => setPrivacyAccepted(e.target.checked)}
                      className="mt-0.5 h-4 w-4 rounded border-[#d4c4b0] accent-[#c15334]"
                    />
                    <span>
                      I accept the privacy notice: uploaded videos are processed privately under my
                      verified account, analysis records follow a 7-day prototype retention policy,
                      and outputs are technique assessments—not medical advice.
                    </span>
                  </label>

                  <div className="flex flex-col sm:flex-row sm:items-center gap-3 pt-1">
                    <button
                      type="submit"
                      disabled={loading}
                      className="w-full sm:w-auto min-h-[48px] inline-flex items-center justify-center gap-2 rounded-xl md:rounded-md bg-[#a84427] px-5 py-2.5 text-sm font-medium text-[#faf5ee] hover:bg-[#8f381f] active:scale-[0.98] disabled:opacity-60 transition-transform whitespace-nowrap"
                    >
                      <span>{loading ? 'Sending code...' : 'Send 6-Digit Code'}</span>
                      <ArrowRight className="h-4 w-4" />
                    </button>

                    <button
                      type="button"
                      disabled={loading}
                      onClick={handleGoogleFallbackSignIn}
                      className="w-full sm:w-auto min-h-[48px] inline-flex items-center justify-center rounded-xl md:rounded-md border border-[#d4c4b0] bg-[#f2e8dc] px-4 py-2.5 text-sm font-medium text-[#1c1917] hover:bg-[#e7dac9] active:scale-[0.98] disabled:opacity-60 transition-transform whitespace-nowrap"
                    >
                      Continue with Google
                    </button>
                  </div>
                </form>
              ) : (
                <form onSubmit={handleVerifyOtp} className="mt-5 space-y-4">
                  <div>
                    <div className="flex items-center justify-between mb-1.5">
                      <label htmlFor="otp-code" className="text-sm font-medium text-[#1c1917]">
                        6-digit verification code
                      </label>
                      <button
                        type="button"
                        onClick={() => {
                          setStep('email');
                          setOtpCode('');
                          setPreviewCode(null);
                          setErrorMsg(null);
                        }}
                        className="text-xs font-medium text-[#9f3e23] hover:underline"
                      >
                        Change email
                      </button>
                    </div>
                    <input
                      id="otp-code"
                      type="text"
                      inputMode="numeric"
                      maxLength={6}
                      required
                      value={otpCode}
                      onChange={(e) => setOtpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                      placeholder="000000"
                      className="w-full rounded-md border border-[#d4c4b0] bg-white px-4 py-2.5 font-mono text-lg tracking-[0.35em] text-[#1c1917] focus:border-[#c15334] focus:outline-none"
                    />
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <button
                      type="submit"
                      disabled={loading}
                      className="inline-flex items-center justify-center gap-2 rounded-md bg-[#141210] px-5 py-2.5 text-sm font-medium text-[#b6ff2e] hover:bg-[#2a2521] disabled:opacity-60 transition-colors whitespace-nowrap"
                    >
                      <Check className="h-4 w-4" />
                      <span>{loading ? 'Verifying...' : 'Verify & Open Dashboard'}</span>
                    </button>

                    <button
                      type="button"
                      disabled={cooldownSec > 0 || loading}
                      onClick={handleResendOtp}
                      className="text-xs font-mono text-[#5c534a] hover:text-[#1c1917] disabled:opacity-50"
                    >
                      {cooldownSec > 0 ? `Resend available in ${cooldownSec}s` : 'Resend code'}
                    </button>
                  </div>
                </form>
              )}
            </div>
          </div>

          {/* Right Hero Editorial Visual */}
          <div className="lg:col-span-6 flex flex-col">
            <div className="relative flex-1 min-h-[360px] rounded-lg overflow-hidden border border-[#d4c4b0] bg-[#141210]">
              {!heroImgFailed ? (
                <img
                  src="/src/assets/images/hero_barbell_squat_1796703707229.jpg"
                  alt="Side-view barbell squat setup on wooden lifting platform"
                  referrerPolicy="no-referrer"
                  onError={() => setHeroImgFailed(true)}
                  className="h-full w-full object-cover"
                />
              ) : (
                <div className="h-full w-full flex flex-col items-center justify-center p-8 text-[#f2e8dc]">
                  <Video className="h-10 w-10 text-[#b6ff2e] mb-3" />
                  <p className="font-display text-lg">Side-View Squat Capture</p>
                </div>
              )}

              {/* Precision Overlay Callout Scrim */}
              <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-[#141210]/95 via-[#141210]/70 to-transparent p-6 text-[#f2e8dc]">
                <div className="grid grid-cols-3 gap-4 border-t border-[#f2e8dc]/20 pt-4 font-mono text-xs">
                  <div>
                    <div className="text-[#b6ff2e]">Depth Plane</div>
                    <div className="text-[#f2e8dc]/85 mt-0.5">Hip vs Patella</div>
                  </div>
                  <div>
                    <div className="text-[#b6ff2e]">Bar Track</div>
                    <div className="text-[#f2e8dc]/85 mt-0.5">Midfoot Plumbline</div>
                  </div>
                  <div>
                    <div className="text-[#b6ff2e]">Confidence Gate</div>
                    <div className="text-[#f2e8dc]/85 mt-0.5">Honest Fallback</div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Full-Width Recording Requirements Strip */}
        <section id="recording-guide" className="py-14 border-b border-[#d4c4b0]">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-start">
            <div className="lg:col-span-5">
              <div className="rounded-lg overflow-hidden border border-[#d4c4b0] bg-[#141210]">
                {!guideImgFailed ? (
                  <img
                    src="/src/assets/images/guide_camera_setup_1796703705175.jpg"
                    alt="Level side-elevation squat rack camera framing guide"
                    referrerPolicy="no-referrer"
                    onError={() => setGuideImgFailed(true)}
                    className="w-full aspect-[4/3] object-cover"
                  />
                ) : (
                  <div className="aspect-[4/3] flex items-center justify-center text-[#f2e8dc]">
                    Side-elevation camera framing
                  </div>
                )}
              </div>
            </div>

            <div className="lg:col-span-7 space-y-6">
              <div>
                <p className="text-xs font-mono text-[#9f3e23]">01. Recording Conditions</p>
                <h2 className="font-display text-2xl sm:text-3xl font-bold text-[#1c1917] mt-1">
                  Supported side-view capture & prototype limits
                </h2>
                <p className="text-sm text-[#4a423b] mt-2 leading-relaxed max-w-[65ch]">
                  Accurate geometric assessment depends on unobstructed landmarks. If plates,
                  uprights, or frame edges obscure required points, affected criteria automatically
                  return <strong className="font-medium text-[#1c1917]">Cannot assess</strong>.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-8 gap-y-5 pt-2 border-t border-[#d4c4b0]">
                <div>
                  <h3 className="font-display text-base font-semibold text-[#1c1917]">
                    Camera position
                  </h3>
                  <p className="text-sm text-[#5c534a] mt-1">
                    Side-on, stationary, and approximately level at hip height. No handheld panning.
                  </p>
                </div>
                <div>
                  <h3 className="font-display text-base font-semibold text-[#1c1917]">
                    Full body & barbell framing
                  </h3>
                  <p className="text-sm text-[#5c534a] mt-1">
                    Keep head, torso, hips, knees, both feet, and the full barbell in frame for every rep.
                  </p>
                </div>
                <div>
                  <h3 className="font-display text-base font-semibold text-[#1c1917]">
                    Single athlete, clear lighting
                  </h3>
                  <p className="text-sm text-[#5c534a] mt-1">
                    One lifter and one set per clip. Avoid rack uprights or plates hiding the hip crease.
                  </p>
                </div>
                <div>
                  <h3 className="font-display text-base font-semibold text-[#1c1917]">
                    Configured prototype limits
                  </h3>
                  <p className="text-sm font-mono text-[#5c534a] mt-1">
                    MP4 / MOV / WebM · Max 60 s · Max 200 MB
                  </p>
                  <p className="text-xs text-[#6f655c] mt-0.5">
                    Product limits configured for prototype processing, not standards from the reference.
                  </p>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Assessment Model Table */}
        <section id="assessment-model" className="py-14 border-b border-[#d4c4b0]">
          <div className="max-w-2xl mb-8">
            <p className="text-xs font-mono text-[#9f3e23]">02. Document-Derived Assessment Model</p>
            <h2 className="font-display text-2xl sm:text-3xl font-bold text-[#1c1917] mt-1">
              Every criterion links to its source and observability rule
            </h2>
            <p className="text-sm text-[#4a423b] mt-2 leading-relaxed">
              Rules live in an externalized, versioned YAML skill file separate from core code.
              Evaluators can inspect, edit, and re-run deterministic checks without rewriting application logic.
            </p>
          </div>

          {/* Mobile Stacked Cards for Assessment Model */}
          <div className="space-y-3 md:hidden">
            {ASSESSMENT_MODEL_ROWS.map((row) => (
              <div
                key={row.criterion}
                className="rounded-2xl border border-[#d4c4b0] bg-[#faf5ee] p-4 space-y-1.5"
              >
                <div className="flex items-start justify-between gap-2">
                  <h3 className="font-display text-base font-semibold text-[#1c1917]">
                    {row.criterion}
                  </h3>
                  <span className="font-mono text-[11px] text-[#9f3e23] shrink-0">
                    {row.source}
                  </span>
                </div>
                <p className="text-sm text-[#4a423b]">{row.feasibility}</p>
                <p className="text-xs font-mono text-[#5c534a]">{row.evidence}</p>
              </div>
            ))}
          </div>

          {/* Desktop High-Density Table */}
          <div className="hidden md:block overflow-x-auto rounded-lg border border-[#d4c4b0] bg-[#faf5ee]">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-[#d4c4b0] bg-[#e7dac9]/60 text-xs font-mono text-[#4a423b]">
                  <th className="py-3 px-4 font-semibold">Criterion</th>
                  <th className="py-3 px-4 font-semibold">Side-View Feasibility</th>
                  <th className="py-3 px-4 font-semibold">Required Evidence</th>
                  <th className="py-3 px-4 font-semibold">Primary Source</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#e7dac9]">
                {ASSESSMENT_MODEL_ROWS.map((row) => (
                  <tr key={row.criterion} className="hover:bg-[#f2e8dc]/60 transition-colors">
                    <td className="py-3 px-4 font-medium text-[#1c1917] whitespace-nowrap">
                      {row.criterion}
                    </td>
                    <td className="py-3 px-4 text-[#4a423b]">{row.feasibility}</td>
                    <td className="py-3 px-4 text-[#5c534a]">{row.evidence}</td>
                    <td className="py-3 px-4 font-mono text-xs text-[#9f3e23] whitespace-nowrap">
                      {row.source}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        {/* Explicit Limitations & Safety Boundaries */}
        <section id="limitations" className="py-14">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-8">
            <div className="space-y-2">
              <div className="flex items-center gap-2 text-[#9f3e23]">
                <ShieldAlert className="h-4 w-4" aria-hidden="true" />
                <h3 className="font-display text-base font-semibold text-[#1c1917]">
                  Not medical or injury advice
                </h3>
              </div>
              <p className="text-sm text-[#5c534a] leading-relaxed">
                Outputs evaluate visible movement geometry strictly against the supplied barbell
                squat reference. AI Squat Analysis does not diagnose injury, predict pain, or prescribe rehabilitation.
              </p>
            </div>

            <div className="space-y-2">
              <h3 className="font-display text-base font-semibold text-[#1c1917]">
                No universal score or uncalibrated cm
              </h3>
              <p className="text-sm text-[#5c534a] leading-relaxed">
                No composite 0–100 score is fabricated. Pixel and normalized frame observations are
                never converted to real-world centimetres unless physical calibration is provided.
              </p>
            </div>

            <div className="space-y-2">
              <h3 className="font-display text-base font-semibold text-[#1c1917]">
                Deterministic conclusions win
              </h3>
              <p className="text-sm text-[#5c534a] leading-relaxed">
                Optional language-model explanations verbalize verified findings only. If a
                narrative ever conflicts with the deterministic rule engine, the rule engine overrides it.
              </p>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-[#d4c4b0] py-6">
        <div className="mx-auto max-w-[1320px] px-6 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-[#5c534a]">
          <div className="inline-flex items-center gap-2.5">
            <img
              src="/assets/aistudio/image_e6888b8b.png"
              alt="AI Squat Analysis"
              referrerPolicy="no-referrer"
              className="h-7 w-7 object-contain mix-blend-multiply shrink-0"
            />
            <span>AI Squat Analysis · Evidence-Grounded Barbell Squat Assessment</span>
          </div>
          <span className="font-mono">Private 7-day video retention</span>
        </div>
      </footer>
    </div>
  );
}
