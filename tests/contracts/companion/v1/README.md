# tbt.companion.v1 contract fixtures

App messages carried over the companion LAN data channel (ADR 0021,
R-045/R-046/R-048). This repo owns the protocol; the browser host and the
Android app (ADR 0022) both build from `apps/web/src/companion/protocol.ts`.

## Layout

- `schema.json` - JSON Schema (draft 2020-12). `$defs.phoneMessage` (phone to
  browser) and `$defs.browserMessage` (browser to phone). Strict: unknown
  properties are rejected at every level. One rule is not expressible in JSON
  Schema and lives only in the validator: every trace series has the length
  of `t` (or `u` for shape traces).
- `valid/<from>.<type>[.<case>].json` - messages that MUST pass
  `parsePhoneMessage` (`from` = `phone`) or `parseBrowserMessage`
  (`from` = `browser`), unchanged.
- `invalid/<from>.<type>.<case>.json` - messages that MUST be rejected, one
  defect each. Messages of the other direction are invalid too.

Rule: every `valid/` file passes and every `invalid/` file fails
(`apps/web/src/companion/protocol.test.ts`, which also checks that the schema
lists exactly the implemented message types and op kinds).

## Rules

- `hello` and `incompatible` are frozen across every major, so any version
  can detect a mismatch and answer `incompatible{need}`.
- Results are split (ADR 0021 Framing): `sessionResults` / `historyItem`
  carry metrics only; each `rounds[index]` entry's display traces follow as a
  `roundTraces` message with the same `id`.
- `null` in a live value or trace sample means no reading, never `0`.
- JSON cannot carry NaN or Infinity; the validators reject non-finite numbers.
