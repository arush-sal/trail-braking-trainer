// Is there a newer app? (ADR 0022) A release publishes the APK before its site goes live, so the version the
// site reports can already be downloaded. Android installs it only if it carries the same signature.
import { SITE_ORIGIN, type Http } from './pairing';

const TIMEOUT_MS = 10_000;
/** As Android's versionCode (android/app/build.gradle); null for anything but a release version. */
function rank(v: unknown): number | null {
  const m = typeof v === 'string' ? /^(\d+)\.(\d{1,3})\.(\d{1,3})$/.exec(v) : null;
  return m && Number(m[1]) * 1_000_000 + Number(m[2]) * 1000 + Number(m[3]);
}

/** The site's version if it is newer than this app's. null: it is not, or there was no usable answer. */
export async function newerVersion(http: Http, app: string): Promise<string | null> {
  const mine = rank(app);
  if (mine === null) return null; // a development build
  const r = await http({ url: `${SITE_ORIGIN}/version.json`, method: 'GET', connectTimeout: TIMEOUT_MS, readTimeout: TIMEOUT_MS, disableRedirects: true }).catch(() => null);
  const version = r?.status === 200 ? (r.data as { version?: unknown } | null)?.version : null;
  const theirs = rank(version);
  return theirs !== null && theirs > mine ? (version as string) : null;
}
