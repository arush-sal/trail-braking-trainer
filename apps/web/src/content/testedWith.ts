// What the site may claim about hardware and privacy (R-037, R-039). Every "tested" entry maps to an
// owner-verified row in docs/validation-log.md; change this file only together with that log.
export const SUPPORT_LINE = 'Tested on Linux with Chrome. Windows, macOS and Edge not yet tested.';

export const TESTED: readonly { setup: string; platform: string; note?: string }[] = [
  { setup: 'Fanatec ClubSport DD+ with CSL Elite Pedals V2 (via the base)', platform: 'Ubuntu 24.04, Chrome 159' },
  { setup: 'PlayStation controller', platform: 'Ubuntu 24.04, Chrome 159' },
  { setup: 'Bose QC45 headphones over Bluetooth (audio)', platform: 'Ubuntu 24.04, Chrome 159', note: 'with the PlayStation controller setup' },
];

export const PRIVACY =
  "Your inputs and results stay in this browser: up to 200 finished sessions are kept in History until you delete them. Device setup is saved in this browser too. Feedback you send goes to the developer. Page loads are counted by Cloudflare Web Analytics. Voice commands, and network voices if you turn them on, may send audio or spoken text (including results) to your browser's maker.";
