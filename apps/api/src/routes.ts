// The /api route table. Later features (accounts, relay) add entries here; each route owns its
// own gating. Paths match exactly.
import type { Env } from './env';
import { handleMe, handleSignout } from './auth/account';
import { handleEmailFinish, handleEmailPeek, handleEmailStart } from './auth/email';
import { accountRoute } from './auth/gate';
import { handleGoogleCallback, handleGoogleStart } from './auth/google';
import { handleAccountDelete, handleBrowserRemove, handlePhoneRemove } from './auth/manage';
import { handlePairApprove, handlePairClaim, handlePairDeny, handlePairPoll, handlePairStart, handlePairStatus, handlePairUnpair } from './auth/pair';
import {
  handlePasskeyLoginOptions,
  handlePasskeyLoginVerify,
  handlePasskeyRegisterOptions,
  handlePasskeyRegisterVerify,
  handlePasskeyRemove,
} from './auth/passkey';
import { handleDevices, handleRelay } from './auth/relay';
import { handleFeedback } from './feedback/feedback';

export type Handler = (req: Request, env: Env) => Promise<Response>;
export type Route = { path: string; methods: readonly string[]; handler: Handler };

export const routes: Route[] = [
  { path: '/api/feedback', methods: ['POST'], handler: (req, env) => handleFeedback(req, env) },
  // Optional accounts (ADR 0024): every entry goes through accountRoute (ACCOUNTS_MODE + origin gate).
  { path: '/api/me', methods: ['GET'], handler: accountRoute(handleMe) },
  { path: '/api/auth/signout', methods: ['POST'], handler: accountRoute(handleSignout) },
  { path: '/api/devices', methods: ['GET'], handler: accountRoute(handleDevices) },
  { path: '/api/relay', methods: ['GET'], handler: accountRoute(handleRelay) },
  { path: '/api/auth/email/start', methods: ['POST'], handler: accountRoute(handleEmailStart) },
  { path: '/api/auth/email/peek', methods: ['POST'], handler: accountRoute(handleEmailPeek) },
  { path: '/api/auth/email/finish', methods: ['POST'], handler: accountRoute(handleEmailFinish) },
  { path: '/api/auth/google/start', methods: ['GET'], handler: accountRoute(handleGoogleStart) },
  { path: '/api/auth/google/callback', methods: ['GET'], handler: accountRoute(handleGoogleCallback) },
  { path: '/api/auth/passkey/register/options', methods: ['POST'], handler: accountRoute(handlePasskeyRegisterOptions) },
  { path: '/api/auth/passkey/register/verify', methods: ['POST'], handler: accountRoute(handlePasskeyRegisterVerify) },
  { path: '/api/auth/passkey/login/options', methods: ['POST'], handler: accountRoute(handlePasskeyLoginOptions) },
  { path: '/api/auth/passkey/login/verify', methods: ['POST'], handler: accountRoute(handlePasskeyLoginVerify) },
  { path: '/api/auth/passkey/remove', methods: ['POST'], handler: accountRoute(handlePasskeyRemove) },
  // Phone pairing: start/poll/approve/deny from the signed-in browser, claim/status/unpair from the phone.
  { path: '/api/pair/start', methods: ['POST'], handler: accountRoute(handlePairStart) },
  { path: '/api/pair/claim', methods: ['POST'], handler: accountRoute(handlePairClaim) },
  { path: '/api/pair/poll', methods: ['GET'], handler: accountRoute(handlePairPoll) },
  { path: '/api/pair/approve', methods: ['POST'], handler: accountRoute(handlePairApprove) },
  { path: '/api/pair/deny', methods: ['POST'], handler: accountRoute(handlePairDeny) },
  { path: '/api/pair/status', methods: ['POST'], handler: accountRoute(handlePairStatus) },
  { path: '/api/pair/unpair', methods: ['POST'], handler: accountRoute(handlePairUnpair) },
  { path: '/api/devices/phone/remove', methods: ['POST'], handler: accountRoute(handlePhoneRemove) },
  { path: '/api/devices/browser/remove', methods: ['POST'], handler: accountRoute(handleBrowserRemove) },
  { path: '/api/account/delete', methods: ['POST'], handler: accountRoute(handleAccountDelete) },
];
