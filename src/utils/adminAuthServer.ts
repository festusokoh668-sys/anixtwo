import fs from 'fs';
import path from 'path';

const PRIMARY_ADMIN_EMAIL = 'festusokoh668@gmail.com';

export function loadFirebaseWebApiKey(): string {
  const fromEnv = (process.env.VITE_FIREBASE_API_KEY || '').trim();
  if (fromEnv) return fromEnv;
  try {
    const cfgPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (fs.existsSync(cfgPath)) {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as { apiKey?: string };
      if (parsed.apiKey) return String(parsed.apiKey).trim();
    }
  } catch {
    // ignore
  }
  return '';
}

export async function verifyAdminBearerToken(
  authHeader: string | null | undefined
): Promise<{ ok: boolean; email?: string; error?: string }> {
  const raw = String(authHeader || '').trim();
  const match = raw.match(/^Bearer\s+(.+)$/i);
  if (!match || !match[1]) {
    return { ok: false, error: 'Admin authentication required.' };
  }
  const idToken = match[1].trim();
  const apiKey = loadFirebaseWebApiKey();
  if (!apiKey) {
    return { ok: false, error: 'Authentication service is not configured.' };
  }
  try {
    const res = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken }),
        signal: AbortSignal.timeout(5000),
      }
    );
    if (!res.ok) {
      return { ok: false, error: 'Invalid or expired admin session.' };
    }
    const data = (await res.json()) as {
      users?: Array<{ email?: string; emailVerified?: boolean; localId?: string }>;
    };
    const user = data.users?.[0];
    const email = (user?.email || '').trim().toLowerCase();
    if (!user || !email || !user.emailVerified) {
      return { ok: false, error: 'Verified admin account required.' };
    }
    if (email !== PRIMARY_ADMIN_EMAIL) {
      return { ok: false, error: 'Admin privileges required.' };
    }
    return { ok: true, email };
  } catch {
    return { ok: false, error: 'Unable to verify admin credentials.' };
  }
}
