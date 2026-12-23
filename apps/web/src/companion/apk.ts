// Where the phone app is published (R-050, ADR 0022): used by the site and by the app's own update notice.
const RELEASES = 'https://github.com/arush-sal/trail-braking-trainer/releases';

/** The app of one release; a development build has none, so it gets the list. */
export function apkUrl(version: string): string {
  const v = /^v?(\d+\.\d+\.\d+)$/.exec(version)?.[1];
  return v ? `${RELEASES}/download/v${v}/trail-braking-trainer_${v}_android.apk` : RELEASES;
}
