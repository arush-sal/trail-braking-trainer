# 0023. Training history kept in the browser (IndexedDB), on by default

- Status: accepted; implemented (mock-verified only)
- Date: 2026-12-22
- Requirements: R-049 (amends R-027; supersedes the "results still never stored" part of ADR 0014)

## Context

Spec 1.1 ("No permanent training history") and R-027 kept results in memory
only. The owner now wants history across sessions, readable from the paired
phone (ADR 0021, ADR 0022). Three options were offered:

| Option | Outcome |
|---|---|
| Server-side under the account | Not chosen |
| Phone-only | Not chosen |
| **Browser-only** | **Chosen** |

The owner also chose:
- History works for everyone, signed in or not.
- It is on by default, with a Settings switch and delete.
- The server never stores results.

## Decision

**Ownership.** One module, `apps/web/src/history/store.ts`, owns IndexedDB
database `tbt.history.v1`.

**Stores.**
- `summaries`: list rows of id, end time, mode, drill label, rounds and key
  metrics.
- `sessions`: the `results(false)` payload per id (`docs/results-contract.md`).
  This drops the full-resolution `traces`, keeps the display traces, and
  downsamples the self-paced `shape` series to `MaxDisplayPoints`, which
  `results(false)` leaves at full resolution.
- `meta`: the `enabled` flag.

The flag is deliberately not in `tbt.setup.v1`. `parseSetup` rejects unknown
keys, so a rollback release or an old tab would discard the whole saved
calibration (ADR 0014).

**When a session is saved.**
- On COMPLETE, and on ABORTED when at least one attempt finished.
- Exactly once: the key is a session id fixed at start, and writes are `put`.

**Caps.**
- 200 sessions or about 50 MB (estimated from serialized size), whichever
  comes first. The oldest are pruned first.
- On `QuotaExceededError` the store disables itself and says so.
- Without IndexedDB (private modes, sandboxing), history is off and the UI
  says so.

**Controls.**
- Settings: "Keep training history in this browser", on by default.
- Delete one session, or Delete all.
- "Forget saved setup" does not touch history.

**History view.** Gains a past-sessions list. It works logged out.

**Paired phone.** The phone reads history over the LAN link only (ADR 0021).
History is never uploaded. The phone can also delete a session, after a second
yes; it keeps no copy.

**Guards are updated deliberately, not loosened:**
- The storage guard in `app/setupStore.test.ts` allows `history/store.ts`
  and nothing else.
- `expectOnlySetupStored` (e2e) becomes "setup plus the history database".

## Consequences

- Updates needed elsewhere:
  - R-027, spec 1.1, `docs/results-contract.md` ("memory-only" no longer
    true), `docs/security.md` (storage review) and the README ("Does it store
    my data?") are amended.
  - ADR 0014's "results are never stored" line is superseded by this ADR.
- Anyone with access to this browser profile can read past results. So can a
  paired phone, and it can delete them.
  Shared-computer users can turn history off or delete it.
- Suggestions still apply only on explicit confirm. History does not change
  difficulty automatically (R-026).

## Evidence / validation

- Unit (fake-indexeddb):
  - `history/store.test.ts`: save and list, save-once, on by default, the off
    switch persists, count and size caps, delete one and all, subscribers, no
    IndexedDB, quota error with recovery after delete, shape downsampling.
  - `SessionPanel.test.tsx`: a finished session is saved exactly once with a
    stable id; a stop with no finished round, or results seen only after a
    remount, are not saved.
  - `PastSessions.test.tsx`: list, open, delete one, delete all with confirm,
    on/off/unavailable notes.
  - `DeviceView.test.tsx`: the Settings switch.
  - `setupStore.test.ts`: the storage guard allows `history/store.ts` only.
  - `setupStore` itself is unchanged, so old and new setups parse as before.
- e2e: `drills.spec.ts` covers a finished session surviving a reload,
  opening, and Delete all. `expectOnlySetupAndHistoryStored` checks that
  storage holds `tbt.setup.v1` and `tbt.history.v1` and nothing else.
- Real browsers' private modes, quota behaviour and long-term retention are
  unverified (`docs/validation-log.md`).
