// Direct Device (gamepad / wheel) pieces of the Device view: the connected-device list (Pick input > Details) and
// the Diagnostics sheet content. Logic carried over from the former DevicesPanel.
import { useState, type CSSProperties, type ReactNode } from 'react';
import { AXES } from '../../input/gamepad/adapter';
import { suggestionFor, applySuggestion } from '../../input/gamepad/suggestions';
import { detectCapabilities } from '../../input/gamepad/capabilities';
import type { Axis } from '../../input/types';
import { Badge, Button, Chev } from '../../ui/components';
import type { GamepadState } from './useGamepad';

const LABEL: Record<Axis, string> = { brake: 'Brake', steering: 'Steering', throttle: 'Throttle' };
const fmt = (v: number | null | undefined, d = 3) => (v === null || v === undefined ? 'n/a' : v.toFixed(d));
const pct = (v: number | null, signed: boolean) => (v === null ? 'n/a' : `${signed && v > 0 ? '+' : ''}${Math.round(v * 100)}%`);
const ms = (v: number | null) => (v === null ? 'n/a' : `${v.toFixed(1)} ms`);
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

/** Blocking problems with the Gamepad API itself; shown in Pick input, not hidden in a disclosure. */
export function GamepadAlerts({ g, injected }: { g: GamepadState; injected?: boolean }) {
  const caps = detectCapabilities();
  return (
    <>
      {!injected && !caps.gamepadApi && (
        <p role="alert">
          This browser does not provide the Gamepad API here, so wheels and pedals cannot be read. Use a current Chrome, Edge,
          Firefox or Safari on a page served over HTTPS or localhost, or train with the GT7 collector source.
        </p>
      )}
      {g.view.stats.error && (
        <p role="alert">
          Cannot read gamepads ({g.view.stats.error}). Check that the page is allowed to use gamepads (secure context, browser
          permissions policy, not in a restricted iframe), then reload. Polling continues and will recover automatically.
        </p>
      )}
    </>
  );
}

/** Pick input > Details: connected devices and the opt-in public-info suggestions. */
export function DeviceList({ g }: { g: GamepadState }) {
  const { view, adapter, refresh } = g;
  if (view.devices.length === 0) {
    return (
      <p className="hint">
        No gamepads detected. Connect the wheel or pedals, then press a pedal or button: browsers hide controllers until the
        first input on this page. Still missing? Reconnect the USB cable, close apps that hold the device exclusively, and
        check that the operating system sees it.
      </p>
    );
  }
  return (
    <>
      <ul className="devs">
        {view.devices.map((d, i) => (
          <li key={d.key} className="dev">
            <span className="dev__idx num">{i}</span>
            <span className="dev__name">{d.id}</span>
            <span className="dev__meta tnum">{d.axes.length} {d.axes.length === 1 ? 'axis' : 'axes'}, {plural(d.buttons.length, 'button')}</span>
            <Badge tone="ok"><span className="lamp" aria-hidden="true" />connected</Badge>
          </li>
        ))}
      </ul>
      {view.devices.map((d) => {
        const sg = suggestionFor(d.vid ? { vid: d.vid, pid: d.pid! } : null);
        if (!sg) return null;
        return (
          <div key={d.key} className="srcp__tip">
            <p>{sg.label}. {sg.note} <a href={sg.source} target="_blank" rel="noreferrer">Source</a></p>
            {sg.pedalInvert && (
              <Button
                variant="outline" size="sm"
                onClick={() => {
                  const out = applySuggestion(sg, view.mappings, d.key);
                  for (const a of AXES) if (out[a] !== view.mappings[a]) adapter.setMapping(a, out[a] ?? null);
                  refresh();
                }}
              >
                Apply suggestion (invert mapped pedals)
              </Button>
            )}
          </div>
        );
      })}
    </>
  );
}

function Section({ title, children, open }: { title: string; children: ReactNode; open?: boolean }) {
  return (
    <details className="accordion accordion--sm" open={open}>
      <summary><span className="accordion__title">{title}</span><span className="accordion__summary"><Chev /></span></summary>
      <div className="accordion__body">{children}</div>
    </details>
  );
}

/** Diagnostics sheet: raw values, normalized, polling, visibility, events, capabilities, copy report. */
export function Diagnostics({ g, hz }: { g: GamepadState; hz: number | null }) {
  const { view } = g;
  const [report, setReport] = useState('');
  const caps = detectCapabilities();
  const st = view.stats;
  const copy = () => {
    const text = JSON.stringify(
      {
        timestamp: new Date().toISOString(), userAgent: navigator.userAgent, capabilities: caps,
        devices: view.devices, mappings: view.mappings,
        stats: { ...st, visibilityLog: undefined }, visibilityLog: st.visibilityLog, events: st.events,
      },
      null, 2,
    );
    setReport(text);
    navigator.clipboard?.writeText(text).catch(() => undefined); // best effort; <pre> is the fallback
  };
  return (
    <>
      <p className="hint">Hardware behaviour is unverified until recorded in docs/validation-log.md.</p>
      <div>
        <Section title="Devices" open>
          {view.devices.length === 0 && <p className="hint">No gamepads detected.</p>}
          {view.devices.map((d) => (
            <section key={d.key} className="ddev" aria-label={d.key}>
              <h3 className="diag__h">{d.id}</h3>
              <p className="hint tnum">
                index {d.index}, mapping &quot;{d.mapping || 'none'}&quot;, {d.axes.length} axes, {d.buttons.length} buttons, {d.hz} Hz (value
                changes), {d.unchanged} unchanged polls, timestamp {d.timestamp} (diagnostic only). VID:PID {d.vid ? `${d.vid}:${d.pid}` : 'unknown'}
              </p>
              <ul className="axes">
                {d.axes.map((v, i) => (
                  <li key={i} className="axis">
                    <span className="axis__n num">A{i}</span>
                    <span className="axis__bar" style={{ '--a': Math.max(-1, Math.min(1, v)).toFixed(3) } as CSSProperties} aria-hidden="true"><span /></span>
                    <span className="axis__v num" data-testid={`raw-axis-${i}`}>{fmt(v)}</span>
                  </li>
                ))}
              </ul>
              {d.buttons.length > 0 && (
                <ul className="btnleds" aria-label="Buttons">
                  {d.buttons.map((v, i) => (
                    <li key={i} className={v >= 0.5 ? 'btnled is-on' : 'btnled'}>
                      <span className="num">B{i}</span><span className="sr-only"> <span data-testid={`raw-button-${i}`}>{fmt(v)}</span></span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          ))}
        </Section>
        <Section title="Normalized and polling">
          <dl className="diagkv tnum">
            {AXES.map((a) => (
              <div key={a}><dt>{LABEL[a]}</dt><dd>{pct(view.frame?.[a].normalized ?? null, a === 'steering')}</dd></div>
            ))}
            <div><dt>Frame rate</dt><dd>{hz === null ? '--' : `${hz} Hz`}</dd></div>
            <div>
              <dt>Polling</dt>
              <dd>
                {st.polls} polls, {st.missedPolls} missed (interval gaps). Visible interval p50 {ms(st.visibleIntervals.p50)} / p95 {ms(st.visibleIntervals.p95)} / max {ms(st.visibleIntervals.max)}. Hidden interval p50 {ms(st.hiddenIntervals.p50)} / p95 {ms(st.hiddenIntervals.p95)} / max {ms(st.hiddenIntervals.max)} ({st.hiddenIntervals.count} samples).
              </dd>
            </div>
          </dl>
        </Section>
        <Section title="Visibility">
          <ul className="events tnum">
            {st.visibilityLog.map((v, i) => <li key={i}><span className="num">{v.atMs.toFixed(0)} ms</span>{v.state}</li>)}
          </ul>
          <p className="hint">Gaps while hidden: {st.gaps.filter((x) => x.hidden).length}</p>
        </Section>
        <Section title="Source events">
          {st.events.length === 0 && <p className="hint">none</p>}
          <ol className="events tnum" role="log" aria-label="Source events">
            {st.events.map((e, i) => (
              <li key={i}>
                <span className="num">{e.atMs.toFixed(0)} ms</span>{e.type} {e.axis ?? ''} {e.deviceId ?? e.message ?? ''}
                {e.type === 'source-ambiguous' ? ' - identical controllers, reselect the device under Advanced' : ''}
              </li>
            ))}
          </ol>
        </Section>
        <Section title="Capabilities">
          <dl className="diagkv">
            <div><dt>Gamepad API</dt><dd>{caps.gamepadApi ? 'present' : 'absent'}</dd></div>
            <div><dt>SpeechRecognition / webkitSpeechRecognition</dt><dd>{caps.speechRecognition ? 'present (detection only)' : 'absent'}</dd></div>
            <div><dt>AudioContext</dt><dd>{caps.audioContext ? 'present' : 'absent'}</dd></div>
            <div><dt>Secure context</dt><dd>{caps.secureContext ? 'yes' : 'no'}</dd></div>
          </dl>
        </Section>
      </div>
      <Button variant="outline" className="vstart" onClick={copy}>Copy diagnostics report</Button>
      {report && <pre className="code" data-testid="report">{report}</pre>}
    </>
  );
}
