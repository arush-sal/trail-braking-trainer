# 0014. Persist device setup in the browser (results still never stored)

- Status: accepted; amended by ADR 0023 (finished sessions are now kept in browser-local history)
- Date: 2026-12-16
- Requirements: R-005, R-018, R-026, R-027

## Context
Device setup (input source, gamepad mappings and calibration, key and gamepad
button bindings, speech settings, session volume) lived only in tab memory, so
every reload meant setting up the rig again. The owner found the Device page
unclear about how to "save" and move on, and decided that device setup must
persist across reloads. R-027 still forbids keeping session results.

## Decision
- One module, `apps/web/src/app/setupStore.ts`, owns browser storage. It keeps
  one versioned `localStorage` key, `tbt.setup.v1`, holding JSON with only these
  fields: `v`, `source` (`gamepad` | `gt7`; the e2e test driver is never saved),
  `mappings` (per channel: device id string, kind, index, invert, deadzone,
  min/max/center, calibrated), `keys`, `buttons`, `speech` (categories, voice
  style, radio blip or "follows the style", rate, voice name, the user's own
  "Allow network voices" consent) and `volume`.
- Load is strict: anything malformed, out of range, with unknown fields or from
  another version is ignored and setup starts fresh. Load never throws.
- Saves are debounced (300 ms) and flushed on `pagehide`. A setup equal to the
  defaults removes the key, so storage holds nothing until something differs.
- No storage (private mode, disabled, sandboxed, quota): the store degrades to
  tab-only silently, and the Device copy says so ("Setup is kept while this tab
  is open. Reloading the page resets it." instead of "Setup is saved in this
  browser.").
- A saved mapping is applied only when a connected device has the same device
  key (`gamepad.id` + `#` + ordinal). Until then it stays pending (and saved),
  the channel reads unmapped, and section 1 shows "Saved setup for <device> not
  connected." A channel is therefore never shown calibrated without its device,
  and the step ticks reflect the real current state.
- The sound check confirmation ("Yes, I heard it") is not saved: audio has to
  be unlocked again on every visit, so the user re-confirms.
- "Forget saved setup" (Device footer, with an inline confirm) clears the key
  and resets keys, speech, volume, source and mappings in memory.
- Results, traces, metrics and drills in progress are never stored (R-027).

## Consequences
- The Phase 6 privacy finding "no localStorage" no longer holds; `docs/security.md`
  and R-027 in `docs/requirements.md` are amended.
- The device id string the browser reports (for example "Wheel (Vendor: 046d
  Product: c266)") is stored locally. It is not sent anywhere.
- Anyone with access to this browser profile can read the saved setup; it
  contains no results or personal data beyond that.

## Evidence / validation
- Unit: `setupStore.test.ts` (strict validation, round-trip, debounce,
  defaults not stored, Forget, unavailable or failing storage, and a guard that
  no other source file uses browser storage), `services.test.ts` (round-trip
  through services, test source never saved, Forget, pagehide flush),
  `DeviceView.test.tsx` (pending mapping until its device connects, Forget with
  confirm, honest tab-only copy).
- e2e: `device.spec.ts` (calibrate and learn a key, reload with the fake pad
  present, restored; Forget and reload, reset), `drills.spec.ts` (after a
  completed session storage holds only `tbt.setup.v1` with setup fields only).
- Real hardware and real-browser private modes: unverified
  (`docs/validation-log.md`).
