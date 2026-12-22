import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startD1, type TestD1 } from '../test/d1';

let t: TestD1;
beforeAll(async () => {
  t = await startD1();
});
afterAll(async () => {
  await t.close();
});

async function count(table: string): Promise<number> {
  const row = await t.db.prepare(`SELECT count(*) AS n FROM ${table}`).first<{ n: number }>();
  return row?.n ?? -1;
}

describe('D1 schema', () => {
  it('migrations apply and deleting a user cascades to its rows', async () => {
    const now = Date.now();
    await t.db.batch([
      t.db.prepare('INSERT INTO users (id, email, created_at, last_active_at) VALUES (?, ?, ?, ?)').bind('u1', 'a@x.test', now, now),
      t.db.prepare('INSERT INTO browsers (id, user_id, label, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?)').bind('b1', 'u1', 'Chrome on Linux', now, now),
      t.db
        .prepare('INSERT INTO web_sessions (id, user_id, browser_id, token_hash, created_at, last_seen_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .bind('s1', 'u1', 'b1', 'h1', now, now, now + 1000),
      t.db
        .prepare('INSERT INTO devices (id, user_id, browser_id, name, token_hash, status, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .bind('d1', 'u1', 'b1', 'Pixel', 'th1', 'active', now, now),
      t.db
        .prepare('INSERT INTO passkeys (credential_id, user_id, public_key, counter, transports, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .bind('c1', 'u1', 'pk', 0, '[]', now),
      t.db
        .prepare('INSERT INTO pairing_codes (id, code_hash, user_id, browser_id, device_id, state, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .bind('p1', 'ch1', 'u1', 'b1', 'd1', 'claimed', now + 1000),
    ]);
    await t.db.prepare('DELETE FROM users WHERE id = ?').bind('u1').run();
    for (const table of ['browsers', 'web_sessions', 'devices', 'passkeys', 'pairing_codes']) {
      expect(await count(table), table).toBe(0);
    }
  });

  it('removing a device keeps its pairing code with device_id cleared', async () => {
    const now = Date.now();
    await t.db.batch([
      t.db.prepare('INSERT INTO users (id, email, created_at, last_active_at) VALUES (?, ?, ?, ?)').bind('u2', 'b@x.test', now, now),
      t.db.prepare('INSERT INTO browsers (id, user_id, label, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?)').bind('b2', 'u2', 'Firefox on Linux', now, now),
      t.db
        .prepare('INSERT INTO devices (id, user_id, browser_id, name, token_hash, status, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .bind('d2', 'u2', 'b2', 'Pixel', 'th2', 'pending', now, now),
      t.db
        .prepare('INSERT INTO pairing_codes (id, code_hash, user_id, browser_id, device_id, state, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .bind('p2', 'ch2', 'u2', 'b2', 'd2', 'claimed', now + 1000),
    ]);
    await t.db.prepare('DELETE FROM devices WHERE id = ?').bind('d2').run();
    const code = await t.db.prepare('SELECT device_id FROM pairing_codes WHERE id = ?').bind('p2').first<{ device_id: string | null }>();
    expect(code).toEqual({ device_id: null });
  });

  it('rejects unknown device status and pairing state values', async () => {
    const now = Date.now();
    await t.db.prepare('INSERT INTO users (id, email, created_at, last_active_at) VALUES (?, ?, ?, ?)').bind('u3', 'c@x.test', now, now).run();
    await t.db.prepare('INSERT INTO browsers (id, user_id, label, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?)').bind('b3', 'u3', 'x', now, now).run();
    await expect(
      t.db
        .prepare('INSERT INTO devices (id, user_id, browser_id, name, token_hash, status, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .bind('d3', 'u3', 'b3', 'n', 'th3', 'bogus', now, now)
        .run(),
    ).rejects.toThrow();
    await expect(
      t.db
        .prepare('INSERT INTO pairing_codes (id, code_hash, user_id, browser_id, state, expires_at) VALUES (?, ?, ?, ?, ?, ?)')
        .bind('p3', 'ch3', 'u3', 'b3', 'bogus', now)
        .run(),
    ).rejects.toThrow();
  });

  it('emails are unique case-insensitively', async () => {
    const now = Date.now();
    await t.db.prepare('INSERT INTO users (id, email, created_at, last_active_at) VALUES (?, ?, ?, ?)').bind('u4', 'dup@x.test', now, now).run();
    await expect(
      t.db.prepare('INSERT INTO users (id, email, created_at, last_active_at) VALUES (?, ?, ?, ?)').bind('u5', 'DUP@x.test', now, now).run(),
    ).rejects.toThrow();
  });
});
