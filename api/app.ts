import { verifyAdminBearerToken } from '../src/utils/adminAuthServer.ts';
import {
  buildDailyEpisodeAllowanceKey,
  DAILY_FREE_EPISODE_LIMIT,
  evaluateEpisodeAllowance,
  getLagosViewingDayKey,
  getNextLagosResetTimestamp,
  resolvePremiumPricingForCountry,
  SUPPORTED_PRICING_COUNTRIES,
} from '../src/utils/dailyAllowanceLogic.ts';
import {
  clearAdminSkipOverride,
  resolveEpisodeSkipTimes,
  saveAdminSkipOverride,
} from '../src/utils/skipTimesResolver.ts';
import {
  buildSocialPreviewHtml,
  resolveRequestOrigin,
} from '../src/utils/ogMetadata.ts';
import {
  canRelaySharePayload,
  createShareRoom,
  deleteShareRoom,
  drainShareInbox,
  getShareRoom,
  joinShareRoom,
  pushToShareInbox,
  verifyRoomParticipant,
  type SharePeerRole,
} from '../src/utils/qrShareServerStore.ts';
import { normalizeQrShareCode } from '../src/utils/qrVideoShareLogic.ts';

const SHARE_CORS_HEADERS: Record<string, string> = {
  'Cache-Control': 'no-store',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

const serverAllowanceLedger = new Map<string, Set<string>>();

function resolveBucketKeys(request: Request, actorId?: string): string[] {
  const dayKey = getLagosViewingDayKey(Date.now());
  const forwarded = (
    request.headers.get('x-forwarded-for') ||
    request.headers.get('x-real-ip') ||
    'local'
  )
    .split(',')[0]
    .trim()
    .slice(0, 64);
  const cleanActor = String(actorId || '').trim().slice(0, 128);
  const keys: string[] = [];
  if (cleanActor) keys.push(`${dayKey}::uid:${cleanActor}`);
  if (forwarded) keys.push(`${dayKey}::ip:${forwarded}`);
  return keys.length > 0 ? keys : [`${dayKey}::anon`];
}

function parseOptionalNum(val: unknown): number | null {
  if (val === null || val === undefined || val === '') return null;
  const num = Number(val);
  return Number.isFinite(num) && num >= 0 ? num : null;
}

async function handleAllowanceStatus(request: Request, searchParams: URLSearchParams) {
  const nowMs = Date.now();
  const dayKey = getLagosViewingDayKey(nowMs);
  const nextResetMs = getNextLagosResetTimestamp(nowMs);
  const actorId = searchParams.get('actorId') || undefined;
  const bucketKeys = resolveBucketKeys(request, actorId);

  const merged = new Set<string>();
  for (const bk of bucketKeys) {
    const set = serverAllowanceLedger.get(bk);
    if (set) {
      for (const item of set) merged.add(item);
    }
  }
  const startedEpisodeKeys = Array.from(merged);
  const usedCount = startedEpisodeKeys.length;
  const remainingCount = Math.max(0, DAILY_FREE_EPISODE_LIMIT - usedCount);

  return Response.json(
    {
      dayKey,
      timezone: 'Africa/Lagos',
      resetHourLocal: '08:00 WAT',
      serverNowMs: nowMs,
      nextResetMs,
      maxAllowance: DAILY_FREE_EPISODE_LIMIT,
      startedEpisodeKeys,
      usedCount,
      remainingCount,
    },
    { status: 200, headers: { 'Cache-Control': 'no-store' } }
  );
}

async function handleAllowanceConsume(request: Request) {
  const nowMs = Date.now();
  const dayKey = getLagosViewingDayKey(nowMs);
  const nextResetMs = getNextLagosResetTimestamp(nowMs);

  let body: Record<string, unknown> = {};
  try {
    const parsed = await request.json();
    if (parsed && typeof parsed === 'object') body = parsed as Record<string, unknown>;
  } catch {
    return Response.json(
      { error: 'Invalid JSON request body.' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const actorId = typeof body.actorId === 'string' ? body.actorId : undefined;
  const animeSlug = String(body.animeSlug || '').trim().slice(0, 128);
  const episodeId = String(body.episodeId || '').trim().slice(0, 128);
  const isUnlimited = Boolean(body.isUnlimited);
  const clientKeys = Array.isArray(body.startedEpisodeKeys)
    ? body.startedEpisodeKeys.map((k) => String(k || '').trim()).filter(Boolean)
    : [];

  if (!animeSlug || !episodeId) {
    return Response.json(
      { error: 'animeSlug and episodeId are required.' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const bucketKeys = resolveBucketKeys(request, actorId);
  const merged = new Set<string>();
  for (const k of clientKeys) {
    const clean = k.toLowerCase().slice(0, 160);
    if (clean) merged.add(clean);
  }
  for (const bk of bucketKeys) {
    const set = serverAllowanceLedger.get(bk);
    if (set) {
      for (const item of set) merged.add(item);
    }
  }
  const currentStarted = Array.from(merged);
  const targetKey = buildDailyEpisodeAllowanceKey(animeSlug, episodeId);

  const evaluation = evaluateEpisodeAllowance({
    startedEpisodeKeys: currentStarted,
    targetEpisodeKey: targetKey,
    isUnlimited,
    maxAllowance: DAILY_FREE_EPISODE_LIMIT,
  });

  const toStore = evaluation.allowed ? evaluation.updatedStartedEpisodeKeys : currentStarted;
  for (const bk of bucketKeys) {
    let set = serverAllowanceLedger.get(bk);
    if (!set) {
      set = new Set<string>();
      serverAllowanceLedger.set(bk, set);
    }
    for (const ek of toStore) set.add(ek);
  }

  return Response.json(
    {
      ...evaluation,
      dayKey,
      timezone: 'Africa/Lagos',
      resetHourLocal: '08:00 WAT',
      serverNowMs: nowMs,
      nextResetMs,
    },
    { status: 200, headers: { 'Cache-Control': 'no-store' } }
  );
}

function handlePremiumPricing(request: Request, searchParams: URLSearchParams) {
  const queryCountry = (searchParams.get('country') || '').trim();
  const headerCountry = (
    request.headers.get('x-vercel-ip-country') ||
    request.headers.get('x-appengine-country') ||
    request.headers.get('cf-ipcountry') ||
    request.headers.get('x-country-code') ||
    ''
  )
    .trim()
    .toUpperCase();

  const effectiveCountry = (queryCountry || headerCountry || 'NG').trim().toUpperCase();
  const tier = resolvePremiumPricingForCountry(effectiveCountry);
  const stripeConfigured = Boolean((process.env.STRIPE_SECRET_KEY || '').trim());

  return Response.json(
    {
      detectedCountry: effectiveCountry,
      pricing: tier,
      supportedCountries: SUPPORTED_PRICING_COUNTRIES,
      paymentProvider: 'stripe',
      stripeConfigured,
    },
    { status: 200, headers: { 'Cache-Control': 'no-store' } }
  );
}

async function handlePremiumCheckout(request: Request) {
  let body: Record<string, unknown> = {};
  try {
    const parsed = await request.json();
    if (parsed && typeof parsed === 'object') body = parsed as Record<string, unknown>;
  } catch {
    return Response.json(
      { error: 'Invalid JSON request body.' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const countryCode = String(body.countryCode || 'NG').trim().toUpperCase();
  const email = String(body.email || '').trim().slice(0, 160);
  const uid = String(body.uid || '').trim().slice(0, 128);
  const tier = resolvePremiumPricingForCountry(countryCode);
  const stripeSecretKey = (process.env.STRIPE_SECRET_KEY || '').trim();

  if (!uid || !email) {
    return Response.json(
      { error: 'Please sign in with your AniXTwo account to apply for Premium Membership.' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  if (stripeSecretKey) {
    try {
      const reqUrl = new URL(request.url);
      const origin = (process.env.APP_URL || '').trim().replace(/\/+$/, '') || reqUrl.origin;
      const form = new URLSearchParams();
      form.set('mode', 'subscription');
      form.set('customer_email', email);
      form.set('client_reference_id', uid);
      form.set('success_url', `${origin}/profile?premium_checkout=success`);
      form.set('cancel_url', `${origin}/profile?premium_checkout=cancelled`);
      form.set('line_items[0][quantity]', '1');
      form.set('line_items[0][price_data][currency]', tier.currency.toLowerCase());
      form.set('line_items[0][price_data][unit_amount]', String(tier.amountMinor));
      form.set('line_items[0][price_data][recurring][interval]', 'month');
      form.set('line_items[0][price_data][product_data][name]', 'AniXTwo Premium Membership');
      form.set(
        'line_items[0][price_data][product_data][description]',
        'Unlimited daily anime episodes and supporter recognition on AniXTwo.'
      );

      const stripeRes = await fetch('https://api.stripe.com/v1/checkout/sessions', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${stripeSecretKey}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: form.toString(),
        signal: AbortSignal.timeout(8000),
      });

      if (stripeRes.ok) {
        const session = (await stripeRes.json()) as { id?: string; url?: string };
        if (session.url) {
          return Response.json(
            {
              ok: true,
              mode: 'stripe_redirect',
              stripeConfigured: true,
              sessionId: session.id || '',
              checkoutUrl: session.url,
              pricing: tier,
            },
            { status: 200, headers: { 'Cache-Control': 'no-store' } }
          );
        }
      }
    } catch {
      // Fall through to application-recorded status
    }
  }

  return Response.json(
    {
      ok: true,
      mode: 'application_recorded',
      stripeConfigured: false,
      pricing: tier,
      message:
        'Your Premium Membership application has been recorded. Live Stripe checkout credentials are being finalized; your account remains on the 10 free daily episodes plan until payment verification is completed.',
    },
    { status: 200, headers: { 'Cache-Control': 'no-store' } }
  );
}

async function handleSkipTimesGet(searchParams: URLSearchParams) {
  const animeSlug = (searchParams.get('animeSlug') || '').trim().slice(0, 128);
  const animeTitle = (searchParams.get('title') || '').trim().slice(0, 180);
  const episodeId = (searchParams.get('episodeId') || '').trim().slice(0, 128);
  const episodeNumber = Number(searchParams.get('episode') || 1);
  const seasonParam = searchParams.get('season');
  const seasonNumber = seasonParam ? Number(seasonParam) : undefined;
  const anilistParam = searchParams.get('anilistId');
  const anilistId = anilistParam ? Number(anilistParam) : undefined;
  const malParam = searchParams.get('malId');
  const malId = malParam ? Number(malParam) : undefined;
  const durationParam = searchParams.get('duration');
  const durationSeconds = durationParam ? Number(durationParam) : undefined;
  const mediaTypeParam = searchParams.get('mediaType');
  const mediaType = mediaTypeParam ? mediaTypeParam.slice(0, 32) : undefined;

  if (!animeSlug || !episodeId) {
    return Response.json(
      { error: 'animeSlug and episodeId are required.' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const result = await resolveEpisodeSkipTimes({
    animeSlug,
    animeTitle: animeTitle || animeSlug,
    anilistId: anilistId && Number.isInteger(anilistId) && anilistId > 0 ? anilistId : undefined,
    malId: malId && Number.isInteger(malId) && malId > 0 ? malId : undefined,
    seasonNumber:
      seasonNumber && Number.isInteger(seasonNumber) && seasonNumber > 0 ? seasonNumber : undefined,
    episodeNumber: Number.isFinite(episodeNumber) && episodeNumber > 0 ? Math.floor(episodeNumber) : 1,
    episodeId,
    durationSeconds:
      durationSeconds && Number.isFinite(durationSeconds) && durationSeconds > 0
        ? durationSeconds
        : undefined,
    mediaType,
  });

  return Response.json(result, {
    status: 200,
    headers: {
      'Cache-Control':
        result.source === 'admin' ? 'no-store' : 'public, max-age=300, stale-while-revalidate=600',
    },
  });
}

function handleSocialPreviewHtml(request: Request, searchParams: URLSearchParams) {
  const origin = resolveRequestOrigin({
    forwardedHost: request.headers.get('x-forwarded-host'),
    host: request.headers.get('host'),
    forwardedProto: request.headers.get('x-forwarded-proto'),
    requestUrl: request.url,
    envOrigin: process.env.APP_URL || process.env.VERCEL_PROJECT_PRODUCTION_URL,
  });
  const rawPath = (searchParams.get('path') || '/').trim();
  const safePath = rawPath.startsWith('/') ? rawPath : `/${rawPath}`;
  const html = buildSocialPreviewHtml({
    origin,
    pathname: safePath,
  });
  return new Response(html, {
    status: 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'public, max-age=300, s-maxage=600',
    },
  });
}

export async function GET(request: Request) {
  const { pathname, searchParams } = new URL(request.url);
  const route = searchParams.get('__route') || '';

  if (route === 'og-html') {
    return handleSocialPreviewHtml(request, searchParams);
  }
  if (route === 'allowance-status' || pathname.endsWith('/allowance/status')) {
    return handleAllowanceStatus(request, searchParams);
  }
  if (route === 'premium-pricing' || pathname.endsWith('/premium/pricing')) {
    return handlePremiumPricing(request, searchParams);
  }
  if (route === 'skip-times' || pathname.endsWith('/skip-times')) {
    return handleSkipTimesGet(searchParams);
  }
  if (route === 'share-create' || pathname.endsWith('/share/create')) {
    const room = createShareRoom();
    return Response.json(
      { ok: true, code: room.code, token: room.senderToken, ephemeral: true },
      {
        status: 200,
        headers: {
          ...SHARE_CORS_HEADERS,
          'X-Sora-Share-Persistence': 'ephemeral',
        },
      }
    );
  }
  if (route === 'share-poll' || pathname.endsWith('/share/poll')) {
    const code = normalizeQrShareCode(searchParams.get('code') || '');
    const roleRaw = searchParams.get('role') || '';
    const role: SharePeerRole | null =
      roleRaw === 'sender' ? 'sender' : roleRaw === 'receiver' ? 'receiver' : null;
    const token = searchParams.get('token') || '';
    const afterSeq = Math.max(0, Math.floor(Number(searchParams.get('after') || 0) || 0));
    const room = getShareRoom(code);
    if (!room || !role) {
      return Response.json(
        { ok: false, error: 'Share session expired or was closed.' },
        { status: 404, headers: SHARE_CORS_HEADERS }
      );
    }
    if (!verifyRoomParticipant(room, role, token)) {
      return Response.json(
        { ok: false, error: 'Unauthorized share participant.' },
        { status: 403, headers: SHARE_CORS_HEADERS }
      );
    }
    const { items, latestSeq } = drainShareInbox(room, role, afterSeq);
    return Response.json({ ok: true, items, latestSeq }, { status: 200, headers: SHARE_CORS_HEADERS });
  }
  if (route === 'app-version' || pathname.endsWith('/app-version')) {
    const buildId =
      (process.env.VERCEL_GIT_COMMIT_SHA || process.env.VERCEL_DEPLOYMENT_ID || 'serverless').trim();
    const origin = resolveRequestOrigin({
      forwardedHost: request.headers.get('x-forwarded-host'),
      host: request.headers.get('host'),
      forwardedProto: request.headers.get('x-forwarded-proto'),
      requestUrl: request.url,
      envOrigin: process.env.APP_URL || process.env.VERCEL_PROJECT_PRODUCTION_URL,
    });
    return Response.json(
      {
        ok: true,
        buildId,
        mainWebUrl: origin,
        serverNowMs: Date.now(),
      },
      { status: 200, headers: { 'Cache-Control': 'no-store' } }
    );
  }
  return Response.json({ ok: true, mode: 'serverless' });
}

export async function POST(request: Request) {
  const { pathname, searchParams } = new URL(request.url);
  const route = searchParams.get('__route') || '';

  if (route === 'share-create' || pathname.endsWith('/share/create')) {
    const room = createShareRoom();
    return Response.json(
      { ok: true, code: room.code, token: room.senderToken, ephemeral: true },
      {
        status: 200,
        headers: {
          ...SHARE_CORS_HEADERS,
          'X-Sora-Share-Persistence': 'ephemeral',
        },
      }
    );
  }
  if (route === 'share-join' || pathname.endsWith('/share/join')) {
    let body: Record<string, unknown> = {};
    try {
      const parsed = await request.json();
      if (parsed && typeof parsed === 'object') body = parsed as Record<string, unknown>;
    } catch {
      return Response.json(
        { ok: false, error: 'Invalid JSON request body.' },
        { status: 400, headers: SHARE_CORS_HEADERS }
      );
    }
    const joined = joinShareRoom(String(body.code || ''), {
      allowReclaimIfReceiverSocketClosed: true,
      previousToken: typeof body.previousToken === 'string' ? body.previousToken : null,
    });
    if (!joined.ok) {
      return Response.json(
        { ok: false, error: joined.error },
        { status: joined.status, headers: SHARE_CORS_HEADERS }
      );
    }
    return Response.json(
      { ok: true, code: joined.room.code, token: joined.receiverToken },
      { status: 200, headers: SHARE_CORS_HEADERS }
    );
  }
  if (route === 'share-send' || pathname.endsWith('/share/send')) {
    let body: Record<string, unknown> = {};
    try {
      const parsed = await request.json();
      if (parsed && typeof parsed === 'object') body = parsed as Record<string, unknown>;
    } catch {
      return Response.json(
        { ok: false, error: 'Invalid JSON request body.' },
        { status: 400, headers: SHARE_CORS_HEADERS }
      );
    }
    const code = normalizeQrShareCode(String(body.code || ''));
    const role = body.role === 'receiver' ? 'receiver' : body.role === 'sender' ? 'sender' : null;
    const token = String(body.token || '');
    const room = getShareRoom(code);
    if (!room || !role) {
      return Response.json(
        { ok: false, error: 'Share session expired or was closed.' },
        { status: 404, headers: SHARE_CORS_HEADERS }
      );
    }
    if (!verifyRoomParticipant(room, role, token)) {
      return Response.json(
        { ok: false, error: 'Unauthorized share participant.' },
        { status: 403, headers: SHARE_CORS_HEADERS }
      );
    }
    const activeNow = Date.now();
    room.lastActiveAt = activeNow;
    if (role === 'sender') room.senderLastActiveAt = activeNow;
    else room.receiverLastActiveAt = activeNow;
    const targetRole: SharePeerRole = role === 'sender' ? 'receiver' : 'sender';
    const rawMessages = Array.isArray(body.messages) ? body.messages : [];
    for (let i = 0; i < rawMessages.length; i += 1) {
      const item = rawMessages[i] as Record<string, unknown> | null;
      if (!item || typeof item !== 'object') continue;
      if (item.kind === 'bin' && typeof item.data === 'string') {
        const guard = canRelaySharePayload(room, role, 'bin');
        if (!guard.ok) {
          return Response.json(
            { ok: false, error: guard.error },
            { status: guard.status, headers: SHARE_CORS_HEADERS }
          );
        }
        const pushed = pushToShareInbox(room, targetRole, 'bin', item.data);
        if (!pushed) {
          return Response.json(
            { ok: false, queueFull: true, acceptedCount: i },
            { status: 200, headers: SHARE_CORS_HEADERS }
          );
        }
      } else if (item.kind === 'json' && item.data && typeof item.data === 'object') {
        const payloadData = item.data as Record<string, unknown>;
        const guard = canRelaySharePayload(room, role, 'json', String(payloadData.type || ''));
        if (!guard.ok) {
          return Response.json(
            { ok: false, error: guard.error },
            { status: guard.status, headers: SHARE_CORS_HEADERS }
          );
        }
        pushToShareInbox(room, targetRole, 'json', payloadData);
      }
    }
    return Response.json(
      { ok: true, acceptedCount: rawMessages.length },
      { status: 200, headers: SHARE_CORS_HEADERS }
    );
  }
  if (route === 'share-leave' || pathname.endsWith('/share/leave')) {
    let body: Record<string, unknown> = {};
    try {
      const parsed = await request.json();
      if (parsed && typeof parsed === 'object') body = parsed as Record<string, unknown>;
    } catch {
      body = {};
    }
    const code = normalizeQrShareCode(String(body.code || ''));
    const role = body.role === 'receiver' ? 'receiver' : body.role === 'sender' ? 'sender' : null;
    const token = String(body.token || '');
    const room = getShareRoom(code);
    if (room && role && verifyRoomParticipant(room, role, token)) {
      if (role === 'sender') {
        room.senderOnline = false;
        pushToShareInbox(room, 'receiver', 'json', { type: 'share:peer_left', role: 'sender' });
        deleteShareRoom(room.code);
      } else {
        room.receiverJoined = false;
        room.receiverToken = null;
        pushToShareInbox(room, 'sender', 'json', { type: 'share:peer_left', role: 'receiver' });
      }
    }
    return Response.json({ ok: true }, { status: 200, headers: SHARE_CORS_HEADERS });
  }
  if (route === 'allowance-consume' || pathname.endsWith('/allowance/consume')) {
    return handleAllowanceConsume(request);
  }
  if (route === 'premium-checkout' || pathname.endsWith('/premium/create-checkout-session')) {
    return handlePremiumCheckout(request);
  }
  if (route === 'skip-override' || pathname.endsWith('/skip-times/override')) {
    const authCheck = await verifyAdminBearerToken(request.headers.get('authorization'));
    if (!authCheck.ok) {
      return Response.json(
        { error: authCheck.error || 'Forbidden' },
        { status: 403, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    let body: Record<string, unknown> = {};
    try {
      const parsed = await request.json();
      if (parsed && typeof parsed === 'object') body = parsed as Record<string, unknown>;
    } catch {
      return Response.json(
        { error: 'Invalid JSON request body.' },
        { status: 400, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    const animeSlug = String(body.animeSlug || '').trim().slice(0, 128);
    const episodeId = String(body.episodeId || '').trim().slice(0, 128);
    if (!animeSlug || !episodeId) {
      return Response.json(
        { error: 'animeSlug and episodeId are required.' },
        { status: 400, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    const saved = saveAdminSkipOverride({
      animeSlug,
      episodeId,
      introStart: parseOptionalNum(body.introStart),
      introEnd: parseOptionalNum(body.introEnd),
      outroStart: parseOptionalNum(body.outroStart),
      outroEnd: parseOptionalNum(body.outroEnd),
      durationSeconds: parseOptionalNum(body.durationSeconds) ?? undefined,
      updatedBy: authCheck.email,
    });
    return Response.json(saved, { status: 200, headers: { 'Cache-Control': 'no-store' } });
  }

  return Response.json({ error: 'Not found' }, { status: 404 });
}

export async function DELETE(request: Request) {
  const { pathname, searchParams } = new URL(request.url);
  const route = searchParams.get('__route') || '';

  if (route === 'skip-override' || pathname.endsWith('/skip-times/override')) {
    const authCheck = await verifyAdminBearerToken(request.headers.get('authorization'));
    if (!authCheck.ok) {
      return Response.json(
        { error: authCheck.error || 'Forbidden' },
        { status: 403, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    const animeSlug = (searchParams.get('animeSlug') || '').trim().slice(0, 128);
    const episodeId = (searchParams.get('episodeId') || '').trim().slice(0, 128);
    if (!animeSlug || !episodeId) {
      return Response.json(
        { error: 'animeSlug and episodeId are required.' },
        { status: 400, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    clearAdminSkipOverride(animeSlug, episodeId);
    return Response.json({ ok: true }, { status: 200, headers: { 'Cache-Control': 'no-store' } });
  }

  return Response.json({ error: 'Not found' }, { status: 404 });
}

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: SHARE_CORS_HEADERS });
}
