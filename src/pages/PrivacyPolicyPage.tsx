import React from 'react';
import { ArrowLeft, Mail } from 'lucide-react';
import { BrandLogo } from '../components/BrandLogo';

interface PrivacyPolicyPageProps {
  onNavigate: (path: string) => void;
}

export function PrivacyPolicyPage({ onNavigate }: PrivacyPolicyPageProps) {
  return (
    <main className="relative min-h-screen overflow-hidden bg-[#04140E] pt-24 pb-24 text-slate-200">
      {/* Subtle Top-Right Sweeping Emerald Arc & Oversized AniXTwo Emblem Watermark */}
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
              <stop offset="100%" stopColor="#04140E" stopOpacity="0" />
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
          <BrandLogo size={240} variant="mark" />
        </div>
      </div>

      <div className="relative z-10 mx-auto max-w-4xl px-4 sm:px-8">
        <button
          type="button"
          onClick={() => onNavigate('/')}
          className="mb-6 inline-flex items-center gap-2 border-0 bg-transparent p-0 text-xs font-bold text-emerald-200/75 transition-colors hover:text-white cursor-pointer"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          <span>Back to AniXTwo</span>
        </button>

        {/* Hero Header */}
        <header className="pb-10">
          <h1 className="font-display text-4xl font-extrabold tracking-tight text-white sm:text-5xl">
            Privacy <span className="text-madder-400">Policy</span>
          </h1>
          <p className="mt-3.5 max-w-xl text-base leading-relaxed text-slate-300 sm:text-lg">
            Your privacy matters to us. Learn how we collect, use, and protect your information.
          </p>
          <div className="mt-5 h-1 w-12 rounded-full bg-madder-500" />
        </header>

        {/* Main Rounded Policy Card */}
        <div className="rounded-2xl border border-emerald-400/15 bg-[#082117]/95 px-6 py-2 shadow-[0_24px_70px_rgba(0,0,0,0.75)] backdrop-blur-md sm:px-10 sm:py-4">
          <div className="divide-y divide-white/[0.08] text-sm leading-relaxed text-slate-300 sm:text-[15px]">
            {/* 1. Information We Collect */}
            <section className="py-6 sm:py-7">
              <h2 className="font-display text-lg font-bold text-white sm:text-xl">
                <span className="mr-1.5 text-madder-400">1.</span>
                Information We Collect
              </h2>
              <p className="mt-2.5 text-slate-300">
                We collect information you provide directly, such as your name, email address,
                account preferences, and optional student verification details when you sign up, use
                our services, or contact us. We may also collect usage data, such as episodes
                watched, manga and novel chapters read, playback quality settings, and device
                information to improve your experience.
              </p>
            </section>

            {/* 2. How We Use Your Information */}
            <section className="py-6 sm:py-7">
              <h2 className="font-display text-lg font-bold text-white sm:text-xl">
                <span className="mr-1.5 text-madder-400">2.</span>
                How We Use Your Information
              </h2>
              <p className="mt-2.5 text-slate-300">We use your information to:</p>
              <ul className="mt-3 space-y-2 text-slate-300">
                <li className="flex items-start gap-3">
                  <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-madder-400" />
                  <span>
                    Provide and improve our anime streaming, manga reading, and novel reading services
                  </span>
                </li>
                <li className="flex items-start gap-3">
                  <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-madder-400" />
                  <span>
                    Personalize your experience, including Continue Watching, Continue Reading, and
                    multi-resolution playback preferences (Auto, 240p, 360p, 480p, 720p, 1080p)
                  </span>
                </li>
                <li className="flex items-start gap-3">
                  <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-madder-400" />
                  <span>
                    Manage the daily 10-episode free viewing allowance (resetting at 8:00 AM West
                    Africa Time) and unlimited access for verified Jaystarbliss Studios students
                  </span>
                </li>
                <li className="flex items-start gap-3">
                  <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-madder-400" />
                  <span>Communicate with you about updates, features, and membership options</span>
                </li>
                <li className="flex items-start gap-3">
                  <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-madder-400" />
                  <span>Ensure the safety, reliability, and security of our platform</span>
                </li>
              </ul>
            </section>

            {/* 3. Sharing Your Information */}
            <section className="py-6 sm:py-7">
              <h2 className="font-display text-lg font-bold text-white sm:text-xl">
                <span className="mr-1.5 text-madder-400">3.</span>
                Sharing Your Information
              </h2>
              <p className="mt-2.5 text-slate-300">
                We do not sell or rent your personal information. We may share it only with trusted
                infrastructure partners who help us operate our platform—such as Google Firebase for
                authentication and cloud database synchronization, public anime/manga metadata APIs,
                and Stripe for secure membership payment processing—and only for the purposes
                described in this policy.
              </p>
            </section>

            {/* 4. Data Security */}
            <section className="py-6 sm:py-7">
              <h2 className="font-display text-lg font-bold text-white sm:text-xl">
                <span className="mr-1.5 text-madder-400">4.</span>
                Data Security
              </h2>
              <p className="mt-2.5 text-slate-300">
                We implement appropriate technical and organizational security measures—including
                HTTPS/TLS encryption, strict Cloud Firestore owner-only access rules, and PCI-DSS
                compliant payment handling via Stripe—to protect your information from unauthorized
                access, alteration, disclosure, or destruction.
              </p>
            </section>

            {/* 5. Your Rights */}
            <section className="py-6 sm:py-7">
              <h2 className="font-display text-lg font-bold text-white sm:text-xl">
                <span className="mr-1.5 text-madder-400">5.</span>
                Your Rights
              </h2>
              <p className="mt-2.5 text-slate-300">You have the right to:</p>
              <ul className="mt-3 space-y-2 text-slate-300">
                <li className="flex items-start gap-3">
                  <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-madder-400" />
                  <span>Access and update the personal data we hold about you in Profile &amp; Stats</span>
                </li>
                <li className="flex items-start gap-3">
                  <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-madder-400" />
                  <span>
                    Request corrections or deletion of your watch history, library bookmarks, or
                    account data
                  </span>
                </li>
                <li className="flex items-start gap-3">
                  <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-madder-400" />
                  <span>Opt out of non-essential communications at any time</span>
                </li>
              </ul>
              <p className="mt-3 text-slate-300">
                To exercise these rights, please contact us through our support channels below.
              </p>
            </section>

            {/* 6. Cookies and Tracking */}
            <section className="py-6 sm:py-7">
              <h2 className="font-display text-lg font-bold text-white sm:text-xl">
                <span className="mr-1.5 text-madder-400">6.</span>
                Cookies and Tracking
              </h2>
              <p className="mt-2.5 text-slate-300">
                We use cookies, browser local storage, and IndexedDB to enhance your browsing
                experience, remember your authentication session, preserve your video player caption
                and quality settings, and support offline episode caching. You can manage your
                cookie and site storage preferences in your browser settings.
              </p>
            </section>

            {/* 7. Educational & Practical Software Development Project Notice */}
            <section className="py-6 sm:py-7">
              <h2 className="font-display text-lg font-bold text-white sm:text-xl">
                <span className="mr-1.5 text-madder-400">7.</span>
                Educational &amp; Practical Software Development Project
              </h2>
              <p className="mt-2.5 text-slate-300">
                AniXTwo is an educational and practical software development project created by{' '}
                <a
                  href="https://jaystarblissstudios.com"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-semibold text-white underline decoration-madder-400/70 underline-offset-2 hover:text-madder-300"
                >
                  Jaystarbliss Studios
                </a>{' '}
                to test and evaluate multi-resolution video-streaming methods, adaptive media
                delivery, platform architecture, and user experience in a real-world web
                environment.
              </p>
            </section>

            {/* 8. Changes to This Policy */}
            <section className="py-6 sm:py-7">
              <h2 className="font-display text-lg font-bold text-white sm:text-xl">
                <span className="mr-1.5 text-madder-400">8.</span>
                Changes to This Policy
              </h2>
              <p className="mt-2.5 text-slate-300">
                We may update this Privacy Policy from time to time. Any changes will be posted on
                this page with an updated revision date.
              </p>
            </section>

            {/* 9. Contact Us */}
            <section className="py-6 sm:py-7">
              <h2 className="font-display text-lg font-bold text-white sm:text-xl">
                <span className="mr-1.5 text-madder-400">9.</span>
                Contact Us
              </h2>
              <p className="mt-2 text-slate-300">
                If you have any questions or concerns about this Privacy Policy, please contact us
                at:
              </p>
              <div className="mt-3 flex flex-wrap items-center gap-x-6 gap-y-2">
                <a
                  href="mailto:support@anixtwo.com"
                  className="inline-flex items-center gap-2.5 font-medium text-white transition-colors hover:text-madder-300"
                >
                  <Mail className="h-4 w-4 text-madder-400" />
                  <span>support@anixtwo.com</span>
                </a>
                <a
                  href="https://jaystarblissstudios.com"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-xs font-mono text-slate-400 underline decoration-white/20 underline-offset-2 transition-colors hover:text-white"
                >
                  jaystarblissstudios.com
                </a>
              </div>
            </section>
          </div>
        </div>
      </div>
    </main>
  );
}
