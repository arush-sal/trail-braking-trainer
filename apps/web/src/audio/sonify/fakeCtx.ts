// Test double for the Web Audio surface used by SonifyEngine.
import type { SonifyCtx } from './SonifyEngine';

export class FakeParam {
  value = 0;
  calls: Array<[string, number]> = [];
  /** Every call with its time (and time constant for setTarget). */
  log: Array<{ kind: string; v: number; t: number; tc?: number }> = [];
  setTargetAtTime(v: number, t = 0, tc = 0) { this.value = v; this.calls.push(['target', v]); this.log.push({ kind: 'target', v, t, tc }); return this; }
  setValueAtTime(v: number, t = 0) { this.value = v; this.calls.push(['set', v]); this.log.push({ kind: 'set', v, t }); return this; }
  rampEnds: number[] = [];
  linearRampToValueAtTime(v: number, t = 0) { this.value = v; this.calls.push(['ramp', v]); this.rampEnds.push(t); this.log.push({ kind: 'ramp', v, t }); return this; }
  exponentialRampToValueAtTime(v: number, t = 0) { this.value = v; this.calls.push(['exp', v]); this.log.push({ kind: 'exp', v, t }); return this; }
  cancelScheduledValues(t = 0) { this.log.push({ kind: 'cancel', v: NaN, t }); return this; }
}
type Kind = 'osc' | 'gain' | 'dest' | 'filter' | 'pan' | 'comp' | 'noise';
export class FakeNode {
  id: number;
  type = 'sine';
  frequency = new FakeParam();
  gain = new FakeParam();
  detune = new FakeParam();
  Q = new FakeParam();
  pan = new FakeParam();
  threshold = new FakeParam();
  knee = new FakeParam();
  ratio = new FakeParam();
  attack = new FakeParam();
  release = new FakeParam();
  buffer: unknown = null;
  loop = false;
  out: FakeNode[] = [];
  started: number[] = [];
  stopped: number[] = [];
  onended: (() => void) | null = null;
  constructor(public kind: Kind, id: number) { this.id = id; }
  connect(n: FakeNode | FakeParam) { if (n instanceof FakeNode) this.out.push(n); return n; }
  disconnect() { this.out = []; }
  start(t = 0) { this.started.push(t); }
  stop(t = 0) { this.stopped.push(t); }
  /** True if `target` is reachable downstream of this node. */
  reaches(target: FakeNode, seen = new Set<FakeNode>()): boolean {
    if (this === target) return true;
    if (seen.has(this)) return false;
    seen.add(this);
    return this.out.some((n) => n.reaches(target, seen));
  }
}
export function fakeCtx() {
  const nodes: FakeNode[] = [];
  const mk = (k: Kind) => { const n = new FakeNode(k, nodes.length); nodes.push(n); return n; };
  const dest = mk('dest');
  const ctx = {
    state: 'suspended' as string, currentTime: 1, baseLatency: 0.01, destination: dest, sampleRate: 8000,
    onstatechange: null as null | (() => void),
    resume: async () => { ctx.state = 'running'; ctx.onstatechange?.(); },
    suspend: async () => { if (ctx.state !== 'closed') { ctx.state = 'suspended'; ctx.onstatechange?.(); } },
    close: async () => { ctx.state = 'closed'; ctx.onstatechange?.(); },
    createOscillator: () => mk('osc'),
    createGain: () => mk('gain'),
    createBiquadFilter: () => mk('filter'),
    createStereoPanner: () => mk('pan'),
    createDynamicsCompressor: () => mk('comp'),
    createBufferSource: () => mk('noise'),
    createBuffer: (_ch: number, len: number) => { const d = new Float32Array(len); return { getChannelData: () => d }; },
  };
  return { ctx: ctx as unknown as SonifyCtx, raw: ctx, nodes, dest };
}
