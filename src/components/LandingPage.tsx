import React, { useEffect, useState } from 'react';
import { ArrowRight, Check, KeyRound, Mail, ShieldAlert, Video } from 'lucide-react';
import { apiClient, setAuthToken, type UserProfile } from '../lib/apiClient.ts';
import {
  isSupabaseAuthConfigured,
  requestSupabaseEmailOtp,
  verifySupabaseEmailOtp,
} from '../lib/supabase.ts';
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
    source: 'Reference p.2 / Figure 2-1; p.15',
  },
  {
    criterion: 'Bar over midfoot',
    feasibility: 'Assessable when barbell and full foot remain visible',
    evidence: 'Bar center and estimated midfoot across rep',
    source: 'Reference pp.8-11 / Figures 2-3 to 2-5',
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
    feasibility: 'Not observable from pure side view (defaults to Cannot assess)',
    evidence: 'Requires front or overhead geometry',
    source: 'Reference pp.14, 19-20',
  },
  {
    criterion: 'Knees parallel to feet',
    feasibility: 'Not observable from pure side view (defaults to Cannot assess)',
    evidence: 'Requires front or 45-degree oblique view',
    source: 'Reference pp.14, 22-23',
  },
  {
    criterion: 'Eye gaze',
    feasibility: 'Defaults to Cannot assess unless face/eye resolution is verified',
    evidence: 'Verified high-resolution face/eye landmarks',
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

    const trimmedEmail = email.trim();
    if (!trimmedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
      setErrorMsg('Enter a valid email address to receive a 6-digit verification code.');
      return;
    }
    if (!privacyAccepted) {
      setErrorMsg('Accept the privacy and video retention notice before continuing.');
      return;
    }

    setLoading(true);
    try {
      if (isSupabaseAuthConfigured) {
        const resp = await requestSupabaseEmailOtp(trimmedEmail);
        setStep('otp');
        setCooldownSec(resp.cooldownSeconds);
        setInfoMsg(resp.message);
        setPreviewCode(null);
      } else {
        const resp = await apiClient.requestOtp(trimmedEmail, true);
        setStep('otp');
        setCooldownSec(resp.cooldownSeconds);
        setInfoMsg(resp.message);
        setPreviewCode(
          resp.deliveryMode === 'prototype_preview' && resp.previewCode ? resp.previewCode : null
        );
      }
    } catch (err) {
      const apiErr = err as Error & { retryAfterSeconds?: number };
      if (apiErr.retryAfterSeconds) {
        setCooldownSec(apiErr.retryAfterSeconds);
      }
      setErrorMsg(apiErr.message || 'Unable to send verification code right now.');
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
      if (isSupabaseAuthConfigured) {
        const { accessToken } = await verifySupabaseEmailOtp(email.trim(), otpCode.trim());
        setAuthToken(accessToken);
        const { profile } = await apiClient.getMe();
        setPreviewCode(null);
        onAuthenticated(profile);
      } else {
        const resp = await apiClient.verifyOtp(email.trim(), otpCode.trim());
        setAuthToken(resp.token);
        setPreviewCode(null);
        onAuthenticated(resp.profile);
      }
    } catch (err) {
      setAuthToken(null);
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Invalid or expired 6-digit verification code. Request a new code and try again.'
      );
    } finally {
      setLoading(false);
    }
  }

  async function handleResendOtp() {
    if (cooldownSec > 0 || loading) return;
    setErrorMsg(null);
    setLoading(true);
    try {
      if (isSupabaseAuthConfigured) {
        const resp = await requestSupabaseEmailOtp(email.trim());
        setCooldownSec(resp.cooldownSeconds);
        setInfoMsg('If this email address is valid, a fresh 6-digit verification code has been sent.');
        setPreviewCode(null);
        setOtpCode('');
      } else {
        const resp = await apiClient.requestOtp(email.trim(), true);
        setCooldownSec(resp.cooldownSeconds);
        setInfoMsg('If this email address is valid, a fresh 6-digit single-use code has been issued.');
        setPreviewCode(
          resp.deliveryMode === 'prototype_preview' && resp.previewCode ? resp.previewCode : null
        );
        setOtpCode('');
      }
    } catch (err) {
      const apiErr = err as Error & { retryAfterSeconds?: number };
      if (apiErr.retryAfterSeconds) setCooldownSec(apiErr.retryAfterSeconds);
      setErrorMsg(apiErr.message || 'Unable to resend code right now.');
    } finally {
      setLoading(false);
    }
  }

  function scrollToAuth() {
    document.getElementById('verify-access')?.scrollIntoView({ behavior: 'smooth' });
  }

  return (
    <div className="min-h-screen bg-[#f2e8dc] text-[#1c1917]">
      {/* Strict 3-Zone Top Bar */}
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
                <span>Skill v1.1.0</span>
              </div>

              <h1 className="font-display text-4xl sm:text-5xl font-bold tracking-tight text-[#1c1917] leading-[1.08] max-w-xl">
                Evidence-grounded squat assessment, never guessed coaching.
              </h1>

              <p className="text-base text-[#4a423b] leading-relaxed max-w-[60ch]">
                Upload a side-view barbell squat MP4 or MOV clip to detect every repetition,
                inspect synchronized pose landmark and barbell path overlays, and review per-rep
                conclusions strictly cited to the 35-page squat reference. Whenever evidence is
                occluded or out of frame, AI Squat Analysis reports{' '}
                <strong className="font-semibold text-[#1c1917]">Cannot assess</strong> instead of
                guessing pass or fail.
              </p>

              <div className="flex flex-wrap items-center gap-3 pt-1">
                <PWAInstallButton />
              </div>
            </div>

            {/* Passwordless 6-Digit Email OTP Gate wired to Supabase Auth */}
            <div
              id="verify-access"
              className="rounded-2xl md:rounded-lg border border-[#d4c4b0] bg-[#faf5ee] p-5 sm:p-6"
            >
              <div className="flex items-center justify-between gap-4 pb-4 border-b border-[#e7dac9]">
                <div>
                  <h2 className="font-display text-lg font-semibold text-[#1c1917]">
                    Sign in with 6-digit Email OTP
                  </h2>
                  <p className="text-xs text-[#5c534a] mt-0.5">
                    {isSupabaseAuthConfigured
                      ? 'Supabase Auth passwordless verification · Private user-owned history'
                      : 'Passwordless 6-digit OTP · Add VITE_SUPABASE_URL & VITE_SUPABASE_ANON_KEY to connect live Supabase Auth'}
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

              {previewCode && step === 'otp' && !isSupabaseAuthConfigured && (
                <div className="mt-3 rounded-md bg-[#141210] px-4 py-3 text-[#f2e8dc]">
                  <div className="flex items-center justify-between gap-4">
                    <div>
                      <p className="text-xs font-mono text-[#b6ff2e]">
                        Preview OTP Inbox (Supabase env vars not set)
                      </p>
                      <p className="text-xs text-[#d4c4b0] mt-0.5">
                        Single-use code for {email} · Expires in 10 min · Click to fill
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
                      I accept the privacy notice: videos are processed in-browser under my private
                      authenticated account, stored analysis summaries follow a 7-day retention
                      policy, and outputs are reference-based technique checks—not medical advice.
                    </span>
                  </label>

                  <div className="pt-1">
                    <button
                      type="submit"
                      disabled={loading}
                      className="w-full sm:w-auto min-h-[48px] inline-flex items-center justify-center gap-2 rounded-xl md:rounded-md bg-[#a84427] px-5 py-2.5 text-sm font-medium text-[#faf5ee] hover:bg-[#8f381f] active:scale-[0.98] disabled:opacity-60 transition-transform whitespace-nowrap"
                    >
                      <span>{loading ? 'Sending 6-digit code...' : 'Send 6-Digit Email Code'}</span>
                      <ArrowRight className="h-4 w-4" />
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
                          setInfoMsg(null);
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
                      autoComplete="one-time-code"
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
                      {cooldownSec > 0 ? `Resend available in ${cooldownSec}s` : 'Resend 6-digit code'}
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
                    <div className="text-[#b6ff2e]">Honest Gate</div>
                    <div className="text-[#f2e8dc]/85 mt-0.5">Cannot Assess</div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Recording Requirements Section (PRD Section 11) */}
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
                <p className="text-xs font-mono text-[#9f3e23]">01. Recording Requirements</p>
                <h2 className="font-display text-2xl sm:text-3xl font-bold text-[#1c1917] mt-1">
                  Side-on stable capture & upload limits
                </h2>
                <p className="text-sm text-[#4a423b] mt-2 leading-relaxed max-w-[65ch]">
                  Reliable biomechanical evaluation requires unobstructed side-view landmarks. When
                  plates, rack uprights, or frame edges obscure required points, affected criteria
                  return <strong className="font-medium text-[#1c1917]">Cannot assess</strong>.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-8 gap-y-5 pt-2 border-t border-[#d4c4b0]">
                <div>
                  <h3 className="font-display text-base font-semibold text-[#1c1917]">
                    Side-on stable camera
                  </h3>
                  <p className="text-sm text-[#5c534a] mt-1">
                    Place the camera stationary and level directly to your side at hip height. Avoid
                    handheld panning or oblique angles.
                  </p>
                </div>
                <div>
                  <h3 className="font-display text-base font-semibold text-[#1c1917]">
                    Full body, feet & barbell visible
                  </h3>
                  <p className="text-sm text-[#5c534a] mt-1">
                    Keep head, torso, hips, knees, both feet on the floor, and the barbell sleeve
                    clearly inside the frame throughout every rep.
                  </p>
                </div>
                <div>
                  <h3 className="font-display text-base font-semibold text-[#1c1917]">
                    Good lighting · 1 athlete / 1 set
                  </h3>
                  <p className="text-sm text-[#5c534a] mt-1">
                    Record one athlete performing one set in even lighting with clear contrast
                    against the background.
                  </p>
                </div>
                <div>
                  <h3 className="font-display text-base font-semibold text-[#1c1917]">
                    Supported upload limits
                  </h3>
                  <p className="text-sm font-mono text-[#5c534a] mt-1">
                    MP4 / MOV · Max 60 seconds · Max 200 MB
                  </p>
                  <p className="text-xs text-[#6f655c] mt-0.5">
                    Unsupported codecs or empty/oversized clips are rejected with clear guidance.
                  </p>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Assessment Model Table */}
        <section id="assessment-model" className="py-14 border-b border-[#d4c4b0]">
          <div className="max-w-2xl mb-8">
            <p className="text-xs font-mono text-[#9f3e23]">02. Versioned Skill Model (v1.1.0)</p>
            <h2 className="font-display text-2xl sm:text-3xl font-bold text-[#1c1917] mt-1">
              Every criterion links to its exact reference citation
            </h2>
            <p className="text-sm text-[#4a423b] mt-2 leading-relaxed">
              Rules, confidence thresholds, and citations live in a standalone{' '}
              <code className="font-mono text-xs bg-[#e7dac9] px-1.5 py-0.5 rounded">
                squat_assessment_skill.json
              </code>{' '}
              file evaluated deterministically in code.
            </p>
          </div>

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

        {/* Explicit Product Limitations */}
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
                squat reference. AI Squat Analysis does not diagnose injury, predict pain, or
                prescribe rehabilitation.
              </p>
            </div>

            <div className="space-y-2">
              <h3 className="font-display text-base font-semibold text-[#1c1917]">
                Side-view perspective limits
              </h3>
              <p className="text-sm text-[#5c534a] leading-relaxed">
                Stance width, toe angle, and medial/lateral knee tracking require a frontal view and
                always return <strong className="text-[#1c1917]">Cannot assess</strong> on side-view
                footage. Uncalibrated video never claims centimetre precision.
              </p>
            </div>

            <div className="space-y-2">
              <h3 className="font-display text-base font-semibold text-[#1c1917]">
                Deterministic rules decide status
              </h3>
              <p className="text-sm text-[#5c534a] leading-relaxed">
                Every pass, fail, or Cannot assess status is decided deterministically in code from
                tracked landmarks and{' '}
                <code className="font-mono text-xs">squat_assessment_skill.json</code>. Optional
                Gemini coaching text can never override a status.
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
          <span className="font-mono">Skill v1.1.0 · Private 7-day retention</span>
        </div>
      </footer>
    </div>
  );
}
