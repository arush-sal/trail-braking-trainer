# tbt.companion.v1 contract fixtures

App messages carried over the companion LAN data channel (ADR 0021,
R-045/R-046/R-048). This repo owns the protocol; the browser host and the
Android app (ADR 0022) both build from `apps/web/src/companion/protocol.ts`.

## Layout

- `schema.json` - JSON Schema (draft 2020-12) of the known messages.
  `$defs.phoneMessage` (phone to browser) and `$defs.browserMessage` (browser
  to phone). Unknown properties are allowed at every level; every known
  property is strict. One rule is not expressible in JSON Schema and lives
  only in the validator: every trace series has the length of `t` (or `u` for
  shape traces).
- `valid/<from>.<type>[.<case>].json` - messages that MUST NOT be rejected by
  `parsePhoneMessage` (`from` = `phone`) or `parseBrowserMessage`
  (`from` = `browser`). The parsed result equals the fixture with every key
  named `future*` removed (they stand for fields of a newer version).
  `<from>.unknown.<case>.json` holds message types, op kinds or commands this
  version does not know, including messages of the other direction: the parser
  returns `{ "type": "unknown" }`, plus the `id` of a phone op or command so the
  browser can answer `result{ok: false, reason: "unsupported"}`.
- `invalid/<from>.<type>.<case>.json` - messages that MUST be rejected
  (`null`), one defect each: a known field with a wrong type, value or bound,
  a missing required field, or a missing or non-string `type` / `kind`.

Rule: every `valid/` file passes as described and every `invalid/` file
fails (`apps/web/src/companion/protocol.test.ts`, which also checks that the
schema lists exactly the implemented message types and op kinds).

## Rules

- Additive changes within v1 are safe in both directions (the APK and the
  site update separately): receivers drop unknown fields and skip unknown
  message types and op kinds, known fields stay strictly validated, and the
  framing caps (16 KB frames; 8 MB messages, 256 KB from the phone) bound the
  total size. Senders send only the fields they know. A new field is always
  optional.
- `allowed` and `speech` list only what the sender knows: an absent command is
  not allowed, an absent category is unknown.
- **A new enum value is not additive.** Strict fields such as `state`,
  `outcome`, `mode` and `toneStyle` reject values this version does not know,
  and the whole message is dropped. A newer sender maps a new value to a known
  one for peers that lack it, or the change needs a new major.
- `hello{protocol}` carries the major version only. `hello` and
  `incompatible` keep their fields in every major, so any version can detect
  a mismatch and answer `incompatible{need}`.
- Results are split (ADR 0021 Framing): `sessionResults` / `historyItem`
  carry metrics only; each `rounds[index]` entry's display traces follow as a
  `roundTraces` message with the same `id`.
- `null` in a live value or trace sample means no reading, never `0`.
- JSON cannot carry NaN or Infinity; the validators reject non-finite numbers.
