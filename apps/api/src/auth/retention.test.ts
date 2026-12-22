import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../env';
import worker from '../index';
import { startD1, type TestD1 } from '../test/d1';
import { runRetention } from './retention';

let t: TestD1;
let env: Env;
beforeAll(async () => {
  t = await startD1();
  env = { ASSETS: { fetch: vi.fn() }, DB: t.db } as unknown as Env;
});
afterAll(async () => {
  await t.close();
});

const NOW = 1_900_000_000_000;
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const TABLES = ['users', 'auth_challenges', 'email_links', 'email_sends'];
beforeEach(async () => {
  for (const table of TABLES) await t.db.prepare(`DELETE FROM ${table}`).run();
});

const run = (sql: string, ...v: unknown[]) => t.db.prepare(sql).bind(...v).run();
const user = (id: string, lastActive: number) => run('INSERT INTO users (id, email, created_at, last_active_at) VALUES (?, ?, ?, ?)', id, `${id}@x.test`, 0, lastActive);
const link = (id: string, email: string, expires: number) => run('INSERT INTO email_links (token_hash, email, purpose, expires_at) VALUES (?, ?, ?, ?)', id, email, 'signin', expires);
const col = async (sql: string) => (await t.db.prepare(sql).all<{ v: unknown }>()).results.map((r) => r.v);

describe('runRetention', () => {
  it('deletes accounts idle for more than 365 days, with their email links, and keeps the rest', async () => {
    await user('idle366', NOW - 366 * DAY);
    await user('idle364', NOW - 364 * DAY);
    await user('active', NOW);
    await link('l-idle', 'idle366@x.test', NOW + HOUR);
    await link('l-keep', 'idle364@x.test', NOW + HOUR);
    for (const id of ['idle366', 'idle364']) {
      await run("INSERT INTO auth_challenges (id, kind, value, extra, expires_at) VALUES (?, 'google-confirm', 'sub', ?, ?)", id, JSON.stringify({ email: `${id}@x.test` }), NOW + HOUR);
    }
    await runRetention(env, NOW);
    expect(await col('SELECT id AS v FROM auth_challenges')).toEqual(['idle364']);
    expect(await col('SELECT id AS v FROM users ORDER BY id')).toEqual(['active', 'idle364']);
    expect(await col('SELECT token_hash AS v FROM email_links')).toEqual(['l-keep']);
  });

  it('prunes expired rows in every table and keeps fresh ones', async () => {
    await user('u', NOW);
    await run('INSERT INTO browsers (id, user_id, label, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?)', 'b', 'u', 'x', 0, NOW);
    for (const [id, exp] of [['old', NOW - 1], ['new', NOW + 1]] as const) {
      await run('INSERT INTO web_sessions (id, user_id, browser_id, token_hash, created_at, last_seen_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)', id, 'u', 'b', `s-${id}`, 0, 0, exp);
      await run("INSERT INTO pairing_codes (id, code_hash, user_id, browser_id, state, expires_at) VALUES (?, ?, ?, ?, 'open', ?)", id, `c-${id}`, 'u', 'b', exp);
      await run("INSERT INTO auth_challenges (id, kind, value, expires_at) VALUES (?, 'oauth', 'v', ?)", id, exp);
      await link(id, 'someone@x.test', exp);
    }
    await run('INSERT INTO email_sends (email_hash, sent_at) VALUES (?, ?)', 'old', NOW - DAY - 1);
    await run('INSERT INTO email_sends (email_hash, sent_at) VALUES (?, ?)', 'new', NOW - DAY + MIN);
    await runRetention(env, NOW);
    expect(await col('SELECT id AS v FROM web_sessions')).toEqual(['new']);
    expect(await col('SELECT id AS v FROM pairing_codes')).toEqual(['new']);
    expect(await col('SELECT id AS v FROM auth_challenges')).toEqual(['new']);
    expect(await col('SELECT token_hash AS v FROM email_links')).toEqual(['new']);
    expect(await col('SELECT email_hash AS v FROM email_sends')).toEqual(['new']);
  });

  it('prunes pending and denied phones after an hour, never active ones', async () => {
    await user('u', NOW);
    await run('INSERT INTO browsers (id, user_id, label, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?)', 'b', 'u', 'x', 0, NOW);
    for (const status of ['pending', 'denied', 'active']) {
      for (const [age, at] of [['old', NOW - HOUR - 1], ['new', NOW - HOUR + MIN]] as const) {
        const id = `${status}-${age}`;
        await run('INSERT INTO devices (id, user_id, browser_id, name, token_hash, status, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', id, 'u', 'b', 'P', id, status, at, at);
      }
    }
    await runRetention(env, NOW);
    expect(await col('SELECT id AS v FROM devices ORDER BY id')).toEqual(['active-new', 'active-old', 'denied-new', 'pending-new']);
  });

  it('does nothing without a DB binding', async () => {
    await expect(runRetention({ ...env, DB: undefined } as Env, NOW)).resolves.toBeUndefined();
  });
});

describe('scheduled', () => {
  it('runs retention through ctx.waitUntil', async () => {
    await user('idle', Date.now() - 400 * DAY);
    const waits: Promise<unknown>[] = [];
    worker.scheduled({}, env, { waitUntil: (p: Promise<unknown>) => void waits.push(p) });
    expect(waits).toHaveLength(1);
    await Promise.all(waits);
    expect(await col('SELECT id AS v FROM users')).toEqual([]);
  });
});
