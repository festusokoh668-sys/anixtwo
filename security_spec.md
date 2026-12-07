# Sora Security Specification & Adversarial Test Plan

## 1. Data Invariants
1. **PII Isolation**: User emails and private account settings live strictly in `/users/{userId}` and can only be read or written by the matching authenticated UID (`request.auth.uid == userId`) or the verified Owner Admin. Non-admins cannot mutate `accountStatus`.
2. **Duplicate Rating Prevention**: `/reviews/{reviewId}` strictly enforces deterministic document IDs of the form `{animeId}__{userId}` on creation, guaranteeing one review/rating per user per anime at the database level.
3. **Immutable Ownership & Creation Timestamps**: `userId`, `animeId`, and `createdAt` cannot be reassigned during updates. Timestamps (`createdAt`, `updatedAt`, `lastWatchedAt`) must equal `request.time`.
4. **Single-Owner Admin Authorization Integrity**: Only the verified owner admin (`request.auth.token.email.lower() == 'festusokoh668@gmail.com' && request.auth.token.email_verified == true`) may create, update, or delete `/videoSources/{sourceId}`, `/animeCatalog/{animeId}`, `/siteSettings/{settingId}` (`catalog` and `appSync`), `/mangaCatalog/{mangaId}`, `/mangaChapters/{chapterId}`, `/mangaPages/{pageId}`, or moderate `/reviews/{reviewId}` and `/users/{userId}` account status. Delegated admin registries do not grant admin access.
5. **Strict Key & Boundary Enforcement**: Every collection enforces exact `hasAll`/`hasOnly` field sets, `affectedKeys().hasOnly(...)` update branches, type validation, and string length limits.
6. **Watch Party Room & Chat Integrity**: Watch Party rooms prohibit unauthenticated scraping (`allow list: if false`), protect `hostUid` immutability, respect `hostOnlyControls`, and enforce `senderUid == request.auth.uid` plus 400-character message bounds on `/watchParties/{roomCode}/messages/{messageId}`.

## 2. Adversarial "Dirty Dozen" Payloads
1. **Unauthenticated Review Write**: Anonymous client tries `POST /reviews/astral-eclipse__u1` -> `PERMISSION_DENIED`.
2. **UID Spoofing on Review**: User `u1` creates `/reviews/astral-eclipse__u1` with `userId: "u2"` -> `PERMISSION_DENIED`.
3. **Duplicate Rating Bypass Attempt**: User `u1` tries creating `/reviews/astral-eclipse__custom` instead of `astral-eclipse__u1` -> `PERMISSION_DENIED`.
4. **Out-of-Range Rating**: User `u1` submits `rating: 11` or `rating: 0` or `rating: "10"` -> `PERMISSION_DENIED`.
5. **Shadow Ghost Field Injection**: User `u1` adds `isVerified: true` or `role: "admin"` to `/users/u1` or `/reviews/...` -> `PERMISSION_DENIED`.
6. **Cross-User PII Read**: User `u2` attempts `get /users/u1` -> `PERMISSION_DENIED`.
7. **Cross-User Watchlist Mutation**: User `u2` attempts writing `/users/u1/watchlist/astral-eclipse` -> `PERMISSION_DENIED`.
8. **Invalid Watchlist Status Enum**: User `u1` submits `status: "pirated"` -> `PERMISSION_DENIED`.
9. **Negative Playback Position**: User `u1` writes `positionSeconds: -15` in `watchHistory` -> `PERMISSION_DENIED`.
10. **Client Timestamp Forgery**: User `u1` sets `createdAt` to a past timestamp instead of `request.time` -> `PERMISSION_DENIED`.
11. **Non-Admin Catalog / Live Sync Tampering**: Regular user `u1` tries writing `/animeCatalog/astral-eclipse`, `/videoSources/astral-eclipse__ep-1`, or `/siteSettings/appSync` -> `PERMISSION_DENIED`.
12. **Unverified Admin Email Spoof**: User with `email: "festusokoh668@gmail.com"` and `email_verified: false` tries writing `/animeCatalog/...` or `/siteSettings/appSync` -> `PERMISSION_DENIED`.
13. **Watch Party Host Hijack**: Non-host `u2` attempts to update playback state when `hostOnlyControls == true` or mutate `hostUid` -> `PERMISSION_DENIED`.
14. **Self-Un-suspension / Privilege Escalation**: User `u1` attempts updating `accountStatus` on `/users/u1` or writing `/admins/u1` -> `PERMISSION_DENIED`.

