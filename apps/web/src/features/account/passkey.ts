// Passkey prompts through the browser's own JSON helpers (no library). The option is hidden where
// they are missing.
import type { AccountApi, Reply } from './client';

type JsonHelpers = {
  parseCreationOptionsFromJSON?(o: unknown): PublicKeyCredentialCreationOptions;
  parseRequestOptionsFromJSON?(o: unknown): PublicKeyCredentialRequestOptions;
};
const helpers = (): JsonHelpers | undefined => (globalThis as { PublicKeyCredential?: JsonHelpers }).PublicKeyCredential;
export const passkeysSupported = (): boolean => !!helpers()?.parseCreationOptionsFromJSON && !!helpers()?.parseRequestOptionsFromJSON;

/** `cancelled`: the visitor closed the prompt, which is not an error. */
export type PasskeyResult = Reply | 'cancelled';

let running = false; // both ceremonies share one server challenge, so never two at once

async function ceremony(api: AccountApi, path: string, prompt: (o: unknown) => Promise<Credential | null>): Promise<PasskeyResult> {
  if (running) return 'cancelled';
  running = true;
  try {
    return await steps(api, path, prompt);
  } finally {
    running = false;
  }
}

async function steps(api: AccountApi, path: string, prompt: (o: unknown) => Promise<Credential | null>): Promise<PasskeyResult> {
  const options = await api.post(`${path}/options`);
  if (options.status !== 200) return options;
  let credential: Credential | null;
  try {
    credential = await prompt(options.data);
  } catch (e) {
    if (e instanceof DOMException && e.name === 'InvalidStateError') return { status: 409, data: {} }; // already on this device
    return 'cancelled';
  }
  return credential ? api.post(`${path}/verify`, { response: (credential as PublicKeyCredential).toJSON() }) : 'cancelled';
}

export const addPasskey = (api: AccountApi) =>
  ceremony(api, '/api/auth/passkey/register', (o) => navigator.credentials.create({ publicKey: helpers()!.parseCreationOptionsFromJSON!(o) }));
export const signInWithPasskey = (api: AccountApi) =>
  ceremony(api, '/api/auth/passkey/login', (o) => navigator.credentials.get({ publicKey: helpers()!.parseRequestOptionsFromJSON!(o) }));
