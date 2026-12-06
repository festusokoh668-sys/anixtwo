export function shouldHideNavChrome(pathname: string): boolean {
  if (!pathname) return false;
  return (
    pathname.startsWith('/read/') ||
    pathname.startsWith('/read-novel/') ||
    pathname === '/search' ||
    pathname.startsWith('/search/')
  );
}

export function resolveSearchReturnPath(
  lastNonSearchPath: string | null | undefined,
  fallbackPath = '/'
): string {
  const candidate = (lastNonSearchPath || '').trim();
  if (!candidate || candidate === '/search' || candidate.startsWith('/search?') || candidate.startsWith('/search/')) {
    return fallbackPath;
  }
  return candidate;
}
