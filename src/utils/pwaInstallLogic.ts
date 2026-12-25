export type PWABrowserKind =
  | 'edge'
  | 'chrome'
  | 'opera'
  | 'safari'
  | 'firefox'
  | 'samsung'
  | 'other';

export type PWAOSKind =
  | 'windows'
  | 'macos'
  | 'linux'
  | 'chromeos'
  | 'ios'
  | 'android'
  | 'other';

export interface PWAEnvironmentInput {
  userAgent: string;
  platform?: string;
  maxTouchPoints?: number;
  isStandaloneDisplay?: boolean;
  isNavigatorStandalone?: boolean;
  isAppInstalledFlag?: boolean;
  isEmbeddedFrame?: boolean;
}

export interface PWAEnvironmentInfo {
  isInstalled: boolean;
  isEmbedded: boolean;
  isIOS: boolean;
  isAndroid: boolean;
  isDesktop: boolean;
  isInAppBrowser: boolean;
  browserKind: PWABrowserKind;
  osKind: PWAOSKind;
  supportsNativeInstallPrompt: boolean;
}

export function detectPWAEnvironment(input: PWAEnvironmentInput): PWAEnvironmentInfo {
  const ua = input.userAgent || '';
  const platform = (input.platform || '').toLowerCase();
  const maxTouchPoints = typeof input.maxTouchPoints === 'number' ? input.maxTouchPoints : 0;

  const isStandalone = Boolean(
    input.isStandaloneDisplay || input.isNavigatorStandalone || input.isAppInstalledFlag
  );
  const isEmbedded = Boolean(input.isEmbeddedFrame);

  const isClassicIOS = /iphone|ipad|ipod/i.test(ua);
  const isIPadOS =
    (platform === 'macintel' || /macintosh/i.test(ua)) && maxTouchPoints > 1;
  const isIOS = isClassicIOS || isIPadOS;
  const isAndroid = !isIOS && /android/i.test(ua);
  const isDesktop = !isIOS && !isAndroid;

  const isInAppBrowser =
    /FBAN|FBAV|Instagram|WhatsApp|Telegram|Line\/|MicroMessenger|GSA\/|; wv\)/i.test(ua);

  let osKind: PWAOSKind = 'other';
  if (isIOS) {
    osKind = 'ios';
  } else if (isAndroid) {
    osKind = 'android';
  } else if (/cros/i.test(ua)) {
    osKind = 'chromeos';
  } else if (/win/i.test(ua) || platform.indexOf('win') >= 0) {
    osKind = 'windows';
  } else if (/mac/i.test(ua) || platform.indexOf('mac') >= 0) {
    osKind = 'macos';
  } else if (/linux|x11/i.test(ua) || platform.indexOf('linux') >= 0) {
    osKind = 'linux';
  }

  let browserKind: PWABrowserKind = 'other';
  if (/samsungbrowser/i.test(ua)) {
    browserKind = 'samsung';
  } else if (/edg(?:a|ios)?\//i.test(ua)) {
    browserKind = 'edge';
  } else if (/opr\//i.test(ua) || /opera/i.test(ua)) {
    browserKind = 'opera';
  } else if (/firefox|fxios/i.test(ua)) {
    browserKind = 'firefox';
  } else if (/chrome|crios|chromium/i.test(ua)) {
    browserKind = 'chrome';
  } else if (/safari/i.test(ua)) {
    browserKind = 'safari';
  }

  const supportsNativeInstallPrompt =
    !isIOS &&
    !isInAppBrowser &&
    !isEmbedded &&
    (browserKind === 'chrome' ||
      browserKind === 'edge' ||
      browserKind === 'opera' ||
      browserKind === 'samsung');

  return {
    isInstalled: isStandalone,
    isEmbedded,
    isIOS,
    isAndroid,
    isDesktop,
    isInAppBrowser,
    browserKind,
    osKind,
    supportsNativeInstallPrompt,
  };
}

export function buildStandaloneInstallHref(currentHref: string): string {
  try {
    const parsed = new URL(currentHref);
    parsed.searchParams.set('install', '1');
    return parsed.toString();
  } catch {
    if (!currentHref) return '/?install=1';
    if (currentHref.indexOf('install=1') >= 0) return currentHref;
    return currentHref.indexOf('?') >= 0
      ? `${currentHref}&install=1`
      : `${currentHref}?install=1`;
  }
}

export function stripInstallQueryParam(currentHref: string): string {
  try {
    const parsed = new URL(currentHref);
    if (!parsed.searchParams.has('install')) return parsed.pathname + parsed.search + parsed.hash;
    parsed.searchParams.delete('install');
    return parsed.pathname + parsed.search + parsed.hash;
  } catch {
    return currentHref;
  }
}
