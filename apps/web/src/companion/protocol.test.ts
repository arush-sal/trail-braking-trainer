import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BROWSER_TYPES, OP_KINDS, PHONE_TYPES, parseBrowserMessage, parsePhoneMessage } from './protocol';

// Contract fixtures: tests/contracts/companion/v1 (README there). <from>.<type>[.<case>].json
const dir = join(__dirname, '../../../../tests/contracts/companion/v1');
const load = (sub: string) => readdirSync(join(dir, sub)).sort().map((f) => {
  const [from, type] = f.split('.') as ['phone' | 'browser', string];
  return [f, from, type, JSON.parse(readFileSync(join(dir, sub, f), 'utf8')) as unknown] as const;
});
const valid = load('valid');
const invalid = load('invalid');
const parse = (from: 'phone' | 'browser', m: unknown) => (from === 'phone' ? parsePhoneMessage(m) : parseBrowserMessage(m));
/** Valid fixtures mark unknown (newer) fields with a `future` prefix; the parser must drop them. */
const stripFuture = (x: unknown): unknown =>
  Array.isArray(x) ? x.map(stripFuture)
    : typeof x === 'object' && x !== null ? Object.fromEntries(Object.entries(x).filter(([k]) => !k.startsWith('future')).map(([k, v]) => [k, stripFuture(v)]))
      : x;

describe('contract fixtures (tbt.companion.v1)', () => {
  it.each(valid)('accepts valid/%s (unknown fields dropped, unknown types ignored)', (_f, from, type, m) => {
    const out = parse(from, m);
    expect(out).not.toBeNull();
    expect(out!.type).toBe(type);
    const o = m as { type?: unknown; id?: unknown };
    const unknownOp = from === 'phone' && (o.type === 'op' || o.type === 'command') && typeof o.id === 'string' ? { id: o.id } : {}; // unknown ops and commands keep their id
    expect(out).toEqual(type === 'unknown' ? { type: 'unknown', ...unknownOp } : stripFuture(m));
  });

  it.each(invalid)('rejects invalid/%s', (_f, from, _type, m) => expect(parse(from, m)).toBeNull());

  it('covers every message type and op kind with valid and invalid fixtures', () => {
    for (const [from, types] of [['phone', PHONE_TYPES], ['browser', BROWSER_TYPES]] as const) {
      for (const t of types) {
        expect(valid.some(([, f, ty]) => f === from && ty === t), `valid ${from}.${t}`).toBe(true);
        expect(invalid.some(([, f, ty]) => f === from && ty === t), `invalid ${from}.${t}`).toBe(true);
      }
    }
    for (const k of OP_KINDS) expect(valid.some(([f]) => f === `phone.op.${k}.json`), `valid op ${k}`).toBe(true);
  });

  it('schema.json lists exactly the implemented message types', () => {
    const schema = JSON.parse(readFileSync(join(dir, 'schema.json'), 'utf8')) as {
      $defs: { phoneMessage: { oneOf: { $ref: string }[] }; browserMessage: { oneOf: { $ref: string }[] } } & Record<string, { properties?: { type?: { const?: string }; kind?: { const?: string } } }>;
    };
    const consts = (refs: { $ref: string }[], key: 'type' | 'kind') => refs.map((r) => schema.$defs[r.$ref.split('/').pop()!]!.properties![key]!.const).sort();
    expect(consts(schema.$defs.phoneMessage.oneOf, 'type')).toEqual([...PHONE_TYPES].sort());
    expect(consts(schema.$defs.browserMessage.oneOf, 'type')).toEqual([...BROWSER_TYPES].sort());
    const op = schema.$defs.op as unknown as { oneOf: { $ref: string }[] };
    expect(consts(op.oneOf, 'kind')).toEqual([...OP_KINDS].sort());
  });
});

describe('validators', () => {
  it('never throw on hostile or odd input', () => {
    const deep: Record<string, unknown> = {};
    let cur = deep;
    for (let i = 0; i < 10_000; i++) cur = (cur.drill = {}) as Record<string, unknown>;
    const odd: unknown[] = [undefined, null, 0, 'hello', [], [{}], { type: 'hello' }, { type: 'op' }, { type: 'op', id: 'x', kind: 'setDrill', drill: deep },
      Object.create(null), { type: 'live', b: NaN, s: 0, t: 0 }, { type: 'roundTraces', id: 'x', index: 0, display: { brake: { t: { length: 1 }, actual: [], valid: [] } } },
      { get type() { throw new Error('getter'); } }];
    for (const m of odd) {
      expect(() => parsePhoneMessage(m)).not.toThrow();
      expect(() => parseBrowserMessage(m)).not.toThrow();
      for (const r of [parsePhoneMessage(m), parseBrowserMessage(m)]) expect(r === null || r.type === 'unknown').toBe(true); // never a parsed message
    }
  });

  it('drops unknown keys, including __proto__, into a fresh object without polluting prototypes', () => {
    const m = JSON.parse('{"__proto__":{"polluted":true},"type":"command","id":"a","cmd":"start","constructor":{"x":1}}') as unknown;
    const out = parsePhoneMessage(m);
    expect(out).toEqual({ type: 'command', id: 'a', cmd: 'start' });
    expect(out).not.toBe(m);
    expect(Object.keys(out!)).toEqual(['type', 'id', 'cmd']);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('ignores unknown message types and op kinds, but rejects a missing or non-string discriminator', () => {
    expect(parseBrowserMessage({ type: 'vibrate', ms: 'x' })).toEqual({ type: 'unknown' });
    expect(parsePhoneMessage({ type: 'op', id: '!!', kind: 'futureOp' })).toEqual({ type: 'unknown' });
    expect(parsePhoneMessage({ type: 'op', id: 'a' })).toBeNull();
    expect(parsePhoneMessage({ id: 'a', cmd: 'start' })).toBeNull();
    expect(parseBrowserMessage({ type: ['live'] })).toBeNull();
  });

  it('still validates every known field strictly', () => {
    expect(parsePhoneMessage({ type: 'command', id: 'a', cmd: 'start', futureX: 1 })).toEqual({ type: 'command', id: 'a', cmd: 'start' });
    expect(parsePhoneMessage({ type: 'command', id: 7, cmd: 'start', futureX: 1 })).toBeNull();
    expect(parseBrowserMessage({ type: 'live', b: 2, s: 0, t: 0 })).toBeNull();
    expect(parseBrowserMessage({ type: 'live', b: 0, s: 0, t: 0, target: { b: 0.5, futureAxis: 9 } })).toEqual({ type: 'live', b: 0, s: 0, t: 0, target: { b: 0.5 } });
  });

  it('accepts a maximum-size round (3 axes x 1000 points, every series) and rejects 1001', () => {
    const n = 1000;
    const tr = { t: Array.from({ length: n }, (_, i) => i * 16.7), actual: Array<number | null>(n).fill(0.5), filtered: Array<number>(n).fill(0.5), desired: Array<number>(n).fill(0.4), valid: Array<boolean>(n).fill(true) };
    const sh = { u: Array.from({ length: n }, (_, i) => i / (n - 1)), actual: Array<number>(n).fill(0.5), desired: Array<number>(n).fill(0.4) };
    const m = { type: 'roundTraces', id: 'abc', index: 1199, display: { brake: tr, steering: tr, throttle: tr }, shape: { brake: sh, steering: sh, throttle: sh } };
    expect(parseBrowserMessage(m)).toEqual(m);
    expect(parseBrowserMessage({ ...m, index: 1200 })).toBeNull();
    expect(parseBrowserMessage({ ...m, display: { brake: { ...tr, t: [...tr.t, 1], actual: [...tr.actual, 0], filtered: [...tr.filtered, 0], desired: [...tr.desired, 0], valid: [...tr.valid, true] } } })).toBeNull();
  });

  it('accepts a hello from any major (the link answers incompatible), extra fields dropped', () => {
    expect(parsePhoneMessage({ type: 'hello', protocol: 7, side: 'phone', appVersion: '7.0.0', futureCaps: ['x'] })).toEqual({ type: 'hello', protocol: 7, side: 'phone', appVersion: '7.0.0' });
    expect(parsePhoneMessage({ type: 'hello', protocol: 1.5, side: 'phone', appVersion: '1' })).toBeNull();
  });
});

describe('unknown op kinds and commands keep their id (so the host can answer ok:false)', () => {
  it('passes a valid op id through, and only for ops', () => {
    expect(parsePhoneMessage({ type: 'op', id: 'op-7', kind: 'futureThing', x: 1 })).toEqual({ type: 'unknown', id: 'op-7' });
    expect(parsePhoneMessage({ type: 'op', id: 42, kind: 'futureThing' })).toEqual({ type: 'unknown' }); // bad id: no reply possible
    expect(parsePhoneMessage({ type: 'futureType', id: 'x' })).toEqual({ type: 'unknown' }); // not an op: nothing to answer
    expect(parsePhoneMessage({ type: 'command', id: 'c-7', cmd: 'futureCmd' })).toEqual({ type: 'unknown', id: 'c-7' });
    expect(parsePhoneMessage({ type: 'command', id: 'c-7', cmd: 3 })).toBeNull(); // a known field with a wrong type
  });
});
