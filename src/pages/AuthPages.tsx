import React, { useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, Copy, ExternalLink, Eye, EyeOff, Loader2 } from 'lucide-react';
import { formatFirebaseAuthError, useAuth } from '../context/AuthContext';
import { useLibrary } from '../context/LibraryContext';
import { ASSETS } from '../data/animeCatalog';
import { validateAuthCredentials } from '../utils/catalogLogic';
import { auth } from '../lib/firebase';
import { BrandLogo } from '../components/BrandLogo';
import { consumeSignInReturnPath } from '../components/SignInGateModal';

interface AuthPageProps {
  mode: 'login' | 'register' | 'reset';
  onNavigate: (path: string) => void;
}

export function AuthPage({ mode, onNavigate }: AuthPageProps) {
  const {
    firebaseUser,
    redirectAuthError,
    clearRedirectAuthError,
    loginWithEmail,
    registerWithEmail,
    loginWithGoogle,
    loginWithGoogleRedirect,
    resetPassword,
  } = useAuth();
  const { notify } = useLibrary();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [displayName, setDisplayName] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [unauthorizedHost, setUnauthorizedHost] = useState<{ domain: string; projectId: string } | null>(null);
  const [providerEnableProjectId, setProviderEnableProjectId] = useState<string | null>(null);
  const [canRetryRedirect, setCanRetryRedirect] = useState(false);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  useEffect(() => {
    setErrorMsg(null);
    setUnauthorizedHost(null);
    setProviderEnableProjectId(null);
    setCanRetryRedirect(false);
    setSuccessMsg(null);
    setShowPassword(false);
  }, [mode]);

  useEffect(() => {
    if (!redirectAuthError) return;
    const formatted = formatFirebaseAuthError(redirectAuthError);
    setErrorMsg(formatted.message);
    setUnauthorizedHost(
      formatted.unauthorizedDomain && formatted.projectId
        ? { domain: formatted.unauthorizedDomain, projectId: formatted.projectId }
        : null
    );
    setProviderEnableProjectId(
      formatted.needsProviderEnable && formatted.projectId ? formatted.projectId : null
    );
    setCanRetryRedirect(Boolean(formatted.canRetryWithRedirect));
    clearRedirectAuthError();
  }, [redirectAuthError, clearRedirectAuthError]);

  useEffect(() => {
    if (firebaseUser && !submitting) {
      onNavigate(consumeSignInReturnPath());
    }
  }, [firebaseUser, submitting, onNavigate]);

  const applyFormattedError = (err: unknown) => {
    const formatted = formatFirebaseAuthError(err);
    setErrorMsg(formatted.message);
    setUnauthorizedHost(
      formatted.unauthorizedDomain && formatted.projectId
        ? { domain: formatted.unauthorizedDomain, projectId: formatted.projectId }
        : null
    );
    setProviderEnableProjectId(
      formatted.needsProviderEnable && formatted.projectId ? formatted.projectId : null
    );
    setCanRetryRedirect(Boolean(formatted.canRetryWithRedirect));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setUnauthorizedHost(null);
    setProviderEnableProjectId(null);
    setCanRetryRedirect(false);
    setSuccessMsg(null);

    const validationError = validateAuthCredentials({
      mode,
      email,
      password,
      displayName,
    });
    if (validationError) {
      setErrorMsg(validationError);
      return;
    }

    setSubmitting(true);
    try {
      if (mode === 'login') {
        await loginWithEmail(email, password);
        notify('success', 'Welcome back to Sora Two.');
        onNavigate(consumeSignInReturnPath());
      } else if (mode === 'register') {
        await registerWithEmail(email, password, displayName);
        notify('success', 'Account created! Welcome to Sora Two.');
        onNavigate(consumeSignInReturnPath());
      } else {
        await resetPassword(email);
        setSuccessMsg(
          'Password reset email sent. Check your inbox and follow the link to choose a new password.'
        );
      }
    } catch (err) {
      applyFormattedError(err);
    } finally {
      setSubmitting(false);
    }
  };

  const handleGoogle = async () => {
    setErrorMsg(null);
    setUnauthorizedHost(null);
    setProviderEnableProjectId(null);
    setCanRetryRedirect(false);
    setSuccessMsg(null);
    setSubmitting(true);
    try {
      await loginWithGoogle();
      if (auth.currentUser) {
        notify('success', 'Signed in with Google.');
        onNavigate(consumeSignInReturnPath());
      }
    } catch (err) {
      applyFormattedError(err);
    } finally {
      setSubmitting(false);
    }
  };

  const handleGoogleRedirect = async () => {
    setErrorMsg(null);
    setUnauthorizedHost(null);
    setProviderEnableProjectId(null);
    setCanRetryRedirect(false);
    setSubmitting(true);
    try {
      await loginWithGoogleRedirect();
    } catch (err) {
      applyFormattedError(err);
      setSubmitting(false);
    }
  };

  const heading =
    mode === 'login'
      ? 'Sign in to Sora Two'
      : mode === 'register'
      ? 'Create your Sora Two account'
      : 'Reset your password';

  const subtitle =
    mode === 'login'
      ? 'Sync your watchlist, playback progress, and reviews across every device.'
      : mode === 'register'
      ? 'Join to curate watchlists, rate series, and resume episodes seamlessly.'
      : 'Enter your registered email address and we will send a secure reset link.';

  return (
    <main className="min-h-screen bg-[#050706] pt-24 pb-20 px-4 flex items-center justify-center relative overflow-hidden">
      {/* Subtle Background Cinema Frame */}
      <img
        src={ASSETS.heroShrine}
        alt=""
        aria-hidden="true"
        referrerPolicy="no-referrer"
        className="absolute inset-0 w-full h-full object-cover opacity-20 pointer-events-none"
      />
      <div className="absolute inset-0 bg-gradient-to-t from-[#050706] via-[#050706]/75 to-[#050706]/60" />

      <div className="relative z-10 max-w-md w-full rounded-2xl border border-emerald-400/20 bg-[#0A0F0D]/95 backdrop-blur-md p-6 sm:p-8 shadow-2xl space-y-6">
        <div className="space-y-2.5">
          <div className="inline-flex items-center gap-2.5">
            <BrandLogo size={34} />
            <span className="font-display text-lg font-bold tracking-tight text-white">Sora Two</span>
          </div>
          <h1 className="font-display text-2xl sm:text-3xl font-bold text-white">{heading}</h1>
          <p className="text-sm text-emerald-100/75 leading-relaxed">{subtitle}</p>
        </div>

        <form onSubmit={handleSubmit} noValidate className="space-y-4">
          {mode === 'register' && (
            <div>
              <label htmlFor="auth-name" className="block text-xs font-semibold text-emerald-100/90 mb-1.5">
                Username / Display Name
              </label>
              <input
                id="auth-name"
                type="text"
                autoComplete="name"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="e.g. Akira Sato"
                className="w-full px-3.5 py-2.5 rounded-xl bg-[#121B16] border border-emerald-400/25 text-sm text-white placeholder:text-emerald-200/40 focus:outline-none focus:border-emerald-400 transition-colors"
              />
            </div>
          )}

          <div>
            <label htmlFor="auth-email" className="block text-xs font-semibold text-emerald-100/90 mb-1.5">
              Email Address
            </label>
            <input
              id="auth-email"
              type="email"
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              className="w-full px-3.5 py-2.5 rounded-xl bg-[#121B16] border border-emerald-400/25 text-sm text-white placeholder:text-emerald-200/40 focus:outline-none focus:border-emerald-400 transition-colors"
            />
          </div>

          {mode !== 'reset' && (
            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label htmlFor="auth-password" className="text-xs font-semibold text-emerald-100/90">
                  Password
                </label>
                {mode === 'login' && (
                  <button
                    type="button"
                    onClick={() => onNavigate('/reset-password')}
                    className="p-0 bg-transparent border-0 text-xs font-medium text-emerald-300 hover:text-emerald-200 cursor-pointer"
                  >
                    Forgot password?
                  </button>
                )}
              </div>
              <div className="relative">
                <input
                  id="auth-password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Minimum 6 characters"
                  className="w-full pl-3.5 pr-10 py-2.5 rounded-xl bg-[#121B16] border border-emerald-400/25 text-sm text-white placeholder:text-emerald-200/40 focus:outline-none focus:border-emerald-400 transition-colors"
                />
                <button
                  type="button"
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  onClick={() => setShowPassword((prev) => !prev)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 bg-transparent border-0 text-emerald-200/70 hover:text-white cursor-pointer"
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>
          )}

          {errorMsg && (
            <div
              role="alert"
              className="rounded-xl border border-amber-400/30 bg-amber-950/40 px-3.5 py-2.5 text-xs text-amber-200 leading-relaxed space-y-2"
            >
              <div className="flex items-start gap-2.5">
                <AlertCircle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                <span>{errorMsg}</span>
              </div>
              {(unauthorizedHost || providerEnableProjectId || canRetryRedirect) && (
                <div className="flex flex-wrap items-center gap-2 pl-6 pt-0.5">
                  {unauthorizedHost && (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          navigator.clipboard?.writeText(unauthorizedHost.domain).catch(() => {});
                          notify('info', `Copied ${unauthorizedHost.domain}`);
                        }}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-[#121B16] border border-emerald-400/30 px-2.5 py-1 text-[11px] font-semibold text-emerald-200 hover:bg-emerald-900/60 cursor-pointer"
                      >
                        <Copy className="w-3 h-3" />
                        <span>Copy {unauthorizedHost.domain}</span>
                      </button>
                      <a
                        href={`https://console.firebase.google.com/project/${encodeURIComponent(unauthorizedHost.projectId)}/authentication/settings`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 rounded-lg bg-[#121B16] border border-emerald-400/30 px-2.5 py-1 text-[11px] font-semibold text-emerald-200 hover:bg-emerald-900/60"
                      >
                        <span>Open Firebase Auth Settings</span>
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    </>
                  )}
                  {providerEnableProjectId && (
                    <a
                      href={`https://console.firebase.google.com/project/${encodeURIComponent(providerEnableProjectId)}/authentication/providers`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 rounded-lg bg-[#121B16] border border-emerald-400/30 px-2.5 py-1 text-[11px] font-semibold text-emerald-200 hover:bg-emerald-900/60"
                    >
                      <span>Open Sign-in Providers</span>
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  )}
                  {canRetryRedirect && (
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => void handleGoogleRedirect()}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[#121B16] border border-emerald-400/30 px-2.5 py-1 text-[11px] font-semibold text-emerald-200 hover:bg-emerald-900/60 cursor-pointer disabled:opacity-60"
                    >
                      <span>Try Redirect Sign-In</span>
                    </button>
                  )}
                </div>
              )}
            </div>
          )}

          {successMsg && (
            <div
              role="status"
              className="flex items-start gap-2.5 rounded-xl border border-emerald-400/30 bg-[#121B16] px-3.5 py-2.5 text-xs text-emerald-200 leading-relaxed"
            >
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
              <span>{successMsg}</span>
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-[#047857] via-[#059669] to-[#10B981] px-5 py-3 text-sm font-bold text-white shadow-[0_8px_24px_rgba(16,185,129,0.3)] hover:brightness-110 disabled:opacity-60 transition-all cursor-pointer border-0"
          >
            {submitting && <Loader2 className="w-4 h-4 animate-spin" />}
            <span>
              {mode === 'login'
                ? 'Sign In'
                : mode === 'register'
                ? 'Create Account'
                : 'Send Reset Link'}
            </span>
          </button>
        </form>

        {mode !== 'reset' && (
          <div className="space-y-4">
            <div className="relative flex items-center justify-center">
              <span className="border-t border-emerald-400/15 w-full" />
              <span className="px-3 text-xs text-emerald-200/50 shrink-0">or</span>
              <span className="border-t border-emerald-400/15 w-full" />
            </div>

            <button
              type="button"
              disabled={submitting}
              onClick={handleGoogle}
              className="w-full inline-flex items-center justify-center gap-2.5 rounded-xl bg-[#121B16] hover:bg-[#18251E] border border-emerald-400/25 px-5 py-3 text-sm font-semibold text-white disabled:opacity-60 transition-colors cursor-pointer"
            >
              <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                <path
                  fill="#4285F4"
                  d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"
                />
                <path
                  fill="#34A853"
                  d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z"
                />
                <path
                  fill="#FBBC05"
                  d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z"
                />
                <path
                  fill="#EA4335"
                  d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z"
                />
              </svg>
              <span>Continue with Google</span>
            </button>
          </div>
        )}

        <div className="pt-4 border-t border-emerald-400/15 text-xs text-emerald-100/75 text-center">
          {mode === 'login' && (
            <>
              New to Sora Two?{' '}
              <button
                type="button"
                onClick={() => onNavigate('/register')}
                className="p-0 bg-transparent border-0 text-emerald-300 hover:text-emerald-200 font-semibold cursor-pointer"
              >
                Create an account
              </button>
            </>
          )}
          {mode === 'register' && (
            <>
              Already have an account?{' '}
              <button
                type="button"
                onClick={() => onNavigate('/login')}
                className="p-0 bg-transparent border-0 text-emerald-300 hover:text-emerald-200 font-semibold cursor-pointer"
              >
                Sign in
              </button>
            </>
          )}
          {mode === 'reset' && (
            <button
              type="button"
              onClick={() => onNavigate('/login')}
              className="p-0 bg-transparent border-0 text-emerald-300 hover:text-emerald-200 font-semibold cursor-pointer"
            >
              Back to Sign In
            </button>
          )}
        </div>
      </div>
    </main>
  );
}
