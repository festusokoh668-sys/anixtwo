import React from 'react';
import { ArrowLeft, Mail } from 'lucide-react';
import { BrandLogo } from '../components/BrandLogo';

interface PrivacyPolicyPageProps {
  onNavigate: (path: string) => void;
}

export function PrivacyPolicyPage({ onNavigate }: PrivacyPolicyPageProps) {
  return (
    <main className="relative min-h-screen overflow-hidden bg-transparent pt-24 pb-24 text-slate-200">
      {/* Subtle Top-Right Sweeping Emerald Arc & Oversized Sora Emblem Watermark */}
      <div
        className="pointer-events-none absolute top-14 right-0 z-0 h-[420px] w-[520px] max-w-full overflow-hidden select-none"
        aria-hidden="true"
      >
        <div className="absolute -top-12 -right-12 h-96 w-96 rounded-full bg-emerald-600/15 blur-3xl" />
        <svg
          viewBox="0 0 500 400"
          fill="none"
          className="absolute inset-0 h-full w-full opacity-80"
          preserveAspectRatio="none"
        >
          <defs>
            <linearGradient
              id="tt-privacy-arc"
              x1="460"
              y1="20"
              x2="80"
              y2="380"
              gradientUnits="userSpaceOnUse"
            >
              <stop offset="0%" stopColor="#047857" stopOpacity="0.4" />
              <stop offset="55%" stopColor="#064E3B" stopOpacity="0.2" />
              <stop offset="100%" stopColor="#07130F" stopOpacity="0" />
            </linearGradient>
          </defs>
          <path
            d="M230 0 C 120 80, 55 215, 25 380 L 500 380 L 500 0 Z"
            fill="url(#tt-privacy-arc)"
          />
          <path
            d="M230 0 C 120 80, 55 215, 25 380"
            stroke="#10B981"
            strokeOpacity="0.32"
            strokeWidth="1.5"
          />
        </svg>
        <div className="absolute top-6 right-8 sm:right-16 opacity-[0.22]">
          <BrandLogo size={240} />
        </div>
      </div>

      <div className="relative z-10 mx-auto max-w-4xl px-4 sm:px-8">
        <button
          type="button"
          onClick={() => onNavigate('/')}
          className="mb-6 inline-flex items-center gap-2 border-0 bg-transparent p-0 text-xs font-bold text-emerald-200/75 transition-colors hover:text-white cursor-pointer"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          <span>Back to Sora Two</span>
        </button>

        {/* Hero Header */}
        <header className="pb-10">
          <h1 className="font-display text-4xl font-extrabold tracking-tight text-white sm:text-5xl">
            Privacy <span className="text-madder-400">Policy</span>
          </h1>
          <p className="mt-3 max-w-xl text-base leading-relaxed text-slate-300">
            How we collect, use, and protect your data.
          </p>
          <div className="mt-5 h-1 w-12 rounded-full bg-madder-500" />
        </header>

        {/* Main Rounded Policy Card */}
        <div className="rounded-2xl border border-white/[0.08] bg-[#0B1C16]/95 px-6 py-2 shadow-[0_24px_70px_rgba(0,0,0,0.75)] backdrop-blur-md sm:px-10 sm:py-4">
          <div className="divide-y divide-white/[0.08] text-sm leading-relaxed text-slate-300 sm:text-[15px]">
            {/* 1. Information We Collect */}
            <section className="py-6 sm:py-7">
              <h2 className="font-display text-lg font-bold text-white sm:text-xl">
                <span className="mr-1.5 text-madder-400">1.</span>
                Data We Collect
              </h2>
              <p className="mt-2.5 text-slate-300">
                Account details (name, email, preferences, optional student verification) and usage data (watch history, reading progress, player settings, device info).
              </p>
            </section>

            {/* 2. How We Use Your Information */}
            <section className="py-6 sm:py-7">
              <h2 className="font-display text-lg font-bold text-white sm:text-xl">
                <span className="mr-1.5 text-madder-400">2.</span>
                How We Use Data
              </h2>
              <ul className="mt-3 space-y-2 text-slate-300">
                <li className="flex items-start gap-3">
                  <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-madder-400" />
                  <span>Deliver anime streaming, manga, and novel reading</span>
                </li>
                <li className="flex items-start gap-3">
                  <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-madder-400" />
                  <span>Sync Continue Watching, reading progress, and playback settings</span>
                </li>
                <li className="flex items-start gap-3">
                  <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-madder-400" />
                  <span>Manage fair-use limits and student access</span>
                </li>
                <li className="flex items-start gap-3">
                  <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-madder-400" />
                  <span>Send account and platform updates</span>
                </li>
                <li className="flex items-start gap-3">
                  <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-madder-400" />
                  <span>Maintain platform security and reliability</span>
                </li>
              </ul>
            </section>

            {/* 3. Sharing Your Information */}
            <section className="py-6 sm:py-7">
              <h2 className="font-display text-lg font-bold text-white sm:text-xl">
                <span className="mr-1.5 text-madder-400">3.</span>
                Data Sharing
              </h2>
              <p className="mt-2.5 text-slate-300">
                We never sell or rent your data. We share only what is needed with core providers (Firebase, metadata APIs, and Stripe).
              </p>
            </section>

            {/* 4. Data Security */}
            <section className="py-6 sm:py-7">
              <h2 className="font-display text-lg font-bold text-white sm:text-xl">
                <span className="mr-1.5 text-madder-400">4.</span>
                Security
              </h2>
              <p className="mt-2.5 text-slate-300">
                Protected with HTTPS/TLS encryption, Firestore owner-only access rules, and Stripe payment security.
              </p>
            </section>

            {/* 5. Your Rights */}
            <section className="py-6 sm:py-7">
              <h2 className="font-display text-lg font-bold text-white sm:text-xl">
                <span className="mr-1.5 text-madder-400">5.</span>
                Your Rights
              </h2>
              <ul className="mt-3 space-y-2 text-slate-300">
                <li className="flex items-start gap-3">
                  <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-madder-400" />
                  <span>View and edit your profile data</span>
                </li>
                <li className="flex items-start gap-3">
                  <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-madder-400" />
                  <span>Request deletion of history, library, or account data</span>
                </li>
                <li className="flex items-start gap-3">
                  <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-madder-400" />
                  <span>Opt out of non-essential messages</span>
                </li>
              </ul>
            </section>

            {/* 6. Cookies and Tracking */}
            <section className="py-6 sm:py-7">
              <h2 className="font-display text-lg font-bold text-white sm:text-xl">
                <span className="mr-1.5 text-madder-400">6.</span>
                Cookies &amp; Local Storage
              </h2>
              <p className="mt-2.5 text-slate-300">
                Used to keep you signed in, save player settings, and store offline downloads on your device.
              </p>
            </section>

            {/* 7. Changes to This Policy */}
            <section className="py-6 sm:py-7">
              <h2 className="font-display text-lg font-bold text-white sm:text-xl">
                <span className="mr-1.5 text-madder-400">7.</span>
                Updates
              </h2>
              <p className="mt-2.5 text-slate-300">
                Policy updates are posted here with a revised date.
              </p>
            </section>

            {/* 8. Contact Us */}
            <section className="py-6 sm:py-7">
              <h2 className="font-display text-lg font-bold text-white sm:text-xl">
                <span className="mr-1.5 text-madder-400">8.</span>
                Contact
              </h2>
              <p className="mt-2 text-slate-300">Questions? Email us:</p>
              <div className="mt-3 flex flex-wrap items-center gap-x-6 gap-y-2">
                <a
                  href="mailto:support@sora-stream.app"
                  className="inline-flex items-center gap-2.5 font-medium text-white transition-colors hover:text-madder-300"
                >
                  <Mail className="h-4 w-4 text-madder-400" />
                  <span>support@sora-stream.app</span>
                </a>
              </div>
            </section>
          </div>
        </div>
      </div>
    </main>
  );
}
