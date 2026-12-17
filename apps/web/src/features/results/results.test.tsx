import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { ResultsView } from './ResultsView';
import { linePath } from './chartMath';
import { summaryText } from './summaryText';
import { fixture } from './fixtures';

afterEach(cleanup);
const count = (s: string, ch: string) => s.split(ch).length - 1;

describe('linePath', () => {
  const id = (v: number) => v;
  it('breaks the path at null values and never draws them as zero', () => {
    const d = linePath([0, 1, 2, 3, 4], [1, 2, null, 3, 4], id, id);
    expect(count(d, 'M')).toBe(2);
    expect(d).not.toMatch(/ 0(\s|$)/);
  });
  it('is empty when no samples', () => expect(linePath([0, 1], [null, null], id, id)).toBe(''));
});

const rounds = () => within(screen.getByRole('list', { name: 'Choose a round' })).getAllByRole('button');
const pick = (i: number) => fireEvent.click(rounds()[i]!);

describe('ResultsView (Debrief)', () => {
  it('head: review-only line and a session line from real results (drill, attempts, completed), no sample data', () => {
    const r = fixture();
    r.drill = { name: 'Hold at 40%' } as never;
    const { container } = render(<ResultsView results={r} />);
    expect(screen.getByText('Review only, not needed while driving.')).toBeTruthy();
    expect(screen.getByText('Hold at 40%. 3 attempts, 2 completed.')).toBeTruthy();
    expect(container.textContent).not.toMatch(/sample data/i);
  });
  it('freeform sessions are named Freeform in the session line', () => {
    const r = { ...fixture(), mode: 'freeform' as const };
    render(<ResultsView results={r} />);
    expect(screen.getByText(/^Freeform\. 3 attempts/)).toBeTruthy();
  });

  it('round list: one button per attempt with round, outcome word and dot, and the headline MAE (n/a, never 0)', () => {
    render(<ResultsView results={fixture()} />);
    const b = rounds();
    expect(b).toHaveLength(3);
    expect(b[0]!.textContent).toMatch(/R1\.1.*completed.*4\.2/);
    expect(b[0]!.getAttribute('data-outcome')).toBe('completedTimed');
    expect(b[2]!.textContent).toMatch(/R3\.2.*source lost.*n\/a/);
    expect(b[2]!.querySelector('.lap__out--lost .lamp')).toBeTruthy();
    expect(b[0]!.querySelector('.lap__out--ok .lamp')).toBeTruthy();
    expect(b[0]!.getAttribute('aria-current')).toBe('true');
    expect(b[1]!.getAttribute('aria-current')).toBeNull();
  });
  it('selecting a round drives the chart and the tiles', () => {
    render(<ResultsView results={fixture()} />);
    const before = screen.getByTestId('path-brake-actual').getAttribute('d');
    pick(1);
    expect(rounds()[1]!.getAttribute('aria-current')).toBe('true');
    expect(screen.getByRole('heading', { name: /^R2\.1/ })).toBeTruthy();
    expect(screen.getByTestId('path-brake-actual').getAttribute('d')).not.toBe(before);
    expect(within(screen.getByRole('group', { name: 'Selected round' })).getByText('6.1')).toBeTruthy();
  });

  it('every charted channel has a desired and an actual path with stable test ids', () => {
    render(<ResultsView results={fixture()} />);
    expect(screen.getByTestId('path-brake-desired').getAttribute('d')).toMatch(/^M/);
    expect(screen.getByTestId('path-brake-actual').getAttribute('d')).toMatch(/^M/);
  });
  it('renders invalid sample as a gap in the actual path', () => {
    render(<ResultsView results={fixture()} />);
    const d = screen.getByTestId('path-brake-actual').getAttribute('d')!;
    expect(count(d, 'M')).toBe(2);
  });
  it('toggles raw vs filtered (Chart tools) with a clear label', () => {
    render(<ResultsView results={fixture()} />);
    expect(screen.getByText(/showing raw input/i)).toBeTruthy();
    const before = screen.getByTestId('path-brake-actual').getAttribute('d');
    fireEvent.click(screen.getByRole('switch', { name: /filtered/i }));
    expect(screen.getByText(/showing filtered input/i)).toBeTruthy();
    expect(screen.getByTestId('path-brake-actual').getAttribute('d')).not.toBe(before);
  });
  it('chart tools sit behind a closed disclosure', () => {
    render(<ResultsView results={fixture()} />);
    const tools = screen.getByText('Chart tools').closest('details')!;
    expect(tools.open).toBe(false);
    expect(tools.contains(screen.getByRole('switch', { name: /filtered/i }))).toBe(true);
    expect(tools.contains(screen.getByRole('switch', { name: /data table/i }))).toBe(true);
  });
  it('shows missing channel as unavailable, not zero', () => {
    render(<ResultsView results={fixture()} />);
    expect(screen.getByText(/steering: no data/i)).toBeTruthy();
  });

  it('tiles: MAE, within tolerance, start and end delay, only the ones the round has', () => {
    const r = fixture();
    r.rounds[0]!.accuracy.push(
      { ...r.rounds[0]!.accuracy[0]!, id: 'accuracy.withinTolerance', label: 'Within tolerance', value: 0.97, unit: 'fraction', better: 'higher' },
      { ...r.rounds[0]!.accuracy[0]!, id: 'accuracy.withinTolerance', label: 'Within tolerance', axis: 'steering', value: 0.91, unit: 'fraction', better: 'higher' },
    );
    r.rounds[0]!.timing.push({ ...r.rounds[0]!.timing[0]!, id: 'timing.endDelay', label: 'End delay', value: -0.12 });
    render(<ResultsView results={r} />);
    const tiles = within(screen.getByRole('group', { name: 'Selected round' }));
    expect(tiles.getByText('Mean abs. error')).toBeTruthy();
    expect(tiles.getByText('4.2')).toBeTruthy();
    expect(tiles.getByText('0.97')).toBeTruthy();
    expect(tiles.getByText('steering 0.91')).toBeTruthy();
    expect(tiles.getByText('+120')).toBeTruthy();
    expect(tiles.getByText('late')).toBeTruthy();
    expect(tiles.getByText('-120')).toBeTruthy();
    expect(tiles.getByText('early')).toBeTruthy();
  });
  it('tiles: the channel is in the accessible name; steering values are marked provisional', () => {
    const r = fixture();
    r.rounds[0]!.accuracy.push(
      { ...r.rounds[0]!.accuracy[0]!, id: 'accuracy.withinTolerance', label: 'Within tolerance', value: 0.97, unit: 'fraction', better: 'higher' },
      { ...r.rounds[0]!.accuracy[0]!, id: 'accuracy.withinTolerance', label: 'Within tolerance', axis: 'steering', value: 0.91, unit: 'fraction', better: 'higher' },
    );
    render(<ResultsView results={r} />);
    const tiles = within(screen.getByRole('group', { name: 'Selected round' }));
    const dt = tiles.getByText('Mean abs. error').closest('dt')!;
    const spoken = (el: Element) => { const c = el.cloneNode(true) as Element; c.querySelectorAll('[aria-hidden="true"]').forEach((n) => n.remove()); return c.textContent!.replace(/\s+/g, ' ').trim(); };
    expect(spoken(dt)).toMatch(/^Brake mean abs\. error$/i);
    expect(tiles.getByText('steering 0.91').closest('dd')!.textContent).toMatch(/provisional/);
  });
  it('a steering headline tile is marked provisional', () => {
    const r = fixture();
    for (const rd of r.rounds) rd.accuracy = rd.accuracy.map((m) => ({ ...m, axis: 'steering' as const }));
    render(<ResultsView results={r} />);
    const dt = within(screen.getByRole('group', { name: 'Selected round' })).getByText('Mean abs. error').closest('dt')!;
    expect(dt.textContent).toMatch(/provisional/);
    expect(rounds()[0]!.textContent).toMatch(/steering mean error \(provisional\)/);
  });
  it('tiles: N/A is N/A with its reason, never 0; absent metrics have no tile', () => {
    render(<ResultsView results={fixture()} />);
    pick(1); // self-paced: start delay N/A
    const tiles = within(screen.getByRole('group', { name: 'Selected round' }));
    const start = tiles.getByText('Start delay').closest('.htile')!;
    expect(start.querySelector('.htile__v')!.textContent).toBe('N/A');
    expect(start.textContent).toMatch(/self-paced drill has no clock/);
    expect(start.textContent).not.toMatch(/\b0\b/);
    expect(tiles.queryByText('End delay')).toBeNull();
    expect(tiles.queryByText('Within tolerance')).toBeNull();
  });
  it('an unscored attempt says so instead of showing tiles', () => {
    render(<ResultsView results={fixture()} />);
    pick(2);
    expect(screen.queryByRole('group', { name: 'Selected round' })).toBeNull();
    expect(screen.getByText(/Not measured: source lost/)).toBeTruthy();
  });

  it('a retried attempt (Retry round) is listed like an invalid one: its own word, not scored, not counted as completed', () => {
    const r = fixture();
    r.rounds[2] = { ...r.rounds[2]!, outcome: 'retried' };
    render(<ResultsView results={r} />);
    const b = rounds();
    expect(b[2]!.getAttribute('data-outcome')).toBe('retried');
    expect(b[2]!.textContent).toMatch(/R3\.2.*retried.*n\/a/);
    expect(screen.getByText(/3 attempts, 2 completed\./)).toBeTruthy();
    pick(2);
    expect(screen.getByText(/Not measured: retried/)).toBeTruthy();
    expect(summaryText(r, 3)).toMatch(/Round 3, attempt 2: retried, discarded\./);
  });
  it('a round retried several times keeps one entry that says how often', () => {
    const r = fixture();
    r.rounds[2] = { ...r.rounds[2]!, outcome: 'retried', retries: 3 };
    render(<ResultsView results={r} />);
    expect(rounds()[2]!.textContent).toMatch(/R3\.2.*retried 3 times/);
    expect(summaryText(r, 3)).toMatch(/Round 3, attempt 2: retried 3 times, discarded\./);
  });

  it('suggestions: one card per recommendation; apply needs an explicit click and confirm (closed by default)', () => {
    const apply = vi.fn();
    const r = fixture();
    render(<ResultsView results={r} onApplyRecommendation={apply} />);
    expect(screen.getAllByRole('article')).toHaveLength(2);
    expect(screen.queryByRole('alertdialog')).toBeNull();
    const btn = screen.getByRole('button', { name: /apply to next session/i });
    expect(btn.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(btn);
    expect(apply).not.toHaveBeenCalled();
    const dlg = screen.getByRole('alertdialog');
    expect(dlg.textContent).toMatch(/Change drill\.rampMs from 800 to 1200 for the next session\?/);
    expect(document.activeElement).toBe(within(dlg).getByRole('button', { name: /confirm apply/i }));
    fireEvent.click(screen.getByRole('button', { name: /cancel/i }));
    expect(apply).not.toHaveBeenCalled();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(document.activeElement).toBe(btn);
    fireEvent.click(btn);
    fireEvent.keyDown(screen.getByRole('alertdialog'), { key: 'Escape' });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    fireEvent.click(btn);
    fireEvent.click(screen.getByRole('button', { name: /confirm apply/i }));
    expect(apply).toHaveBeenCalledTimes(1);
    expect(apply).toHaveBeenCalledWith(r.recommendations[0]);
    expect(screen.getByRole('status', { name: /suggestion status/i }).textContent).toMatch(/next session/i);
    expect(screen.getByRole('button', { name: /applied/i }).getAttribute('aria-disabled')).toBe('true');
  });

  it('More detail (closed) holds every metric with the details switch, compare rounds and trends', () => {
    render(<ResultsView results={fixture()} />);
    const more = screen.getByText('More detail').closest('details')!;
    expect(more.open).toBe(false);
    for (const h of ['Accuracy', 'Smoothness', 'Timing', 'Consistency']) expect(more.contains(screen.getByRole('heading', { name: h }))).toBe(true);
    expect(more.contains(screen.getByRole('heading', { name: /compare rounds/i }))).toBe(true);
    expect(more.contains(screen.getByRole('heading', { name: /session trends/i }))).toBe(true);
    expect(more.contains(screen.getByRole('switch', { name: /metric details/i }))).toBe(true);
  });
  it('renders N/A with reason in the metric table and never 100%', () => {
    const { container } = render(<ResultsView results={fixture()} />);
    expect(screen.getByText(/N\/A — self-paced drill has no clock/)).toBeTruthy();
    expect(container.textContent).not.toMatch(/100\s?%/);
  });
  it('marks low coverage in the table', () => {
    const r = fixture();
    r.rounds[0]!.accuracy[0] = { ...r.rounds[0]!.accuracy[0]!, coverage: 0.5 };
    render(<ResultsView results={r} />);
    expect(screen.getAllByText(/low coverage/).length).toBeGreaterThan(0);
  });
  it('has no composite score/grade anywhere', () => {
    const { container } = render(<ResultsView results={fixture()} />);
    fireEvent.click(screen.getByRole('switch', { name: /metric details/i }));
    const texts = [container.textContent ?? ''];
    container.querySelectorAll('[title],[aria-label]').forEach((e) => texts.push(e.getAttribute('title') ?? '', e.getAttribute('aria-label') ?? ''));
    expect(texts.join(' ')).not.toMatch(/score|grade|overall/i);
  });
  it('signed metrics (bias, delays) say 0 is ideal instead of a direction', () => {
    render(<ResultsView results={fixture()} />);
    expect(screen.getAllByTitle(/0 is ideal/).length).toBeGreaterThan(0);
  });
  it('shows metric details: direction, coverage, formula version', () => {
    render(<ResultsView results={fixture()} />);
    fireEvent.click(screen.getByRole('switch', { name: /metric details/i }));
    expect(screen.getAllByText(/lower is better/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/accuracy\/v1/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/coverage 95%/).length).toBeGreaterThan(0);
  });
  it('self-paced uses normalized progress label, with raw time option', () => {
    render(<ResultsView results={fixture()} />);
    pick(1);
    expect(screen.getAllByText(/normalized over measured round duration/i).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('radio', { name: /raw time/i }));
    expect(screen.queryByText(/normalized over measured round duration/i)).toBeNull();
    expect(screen.getAllByText(/time \(s\)/i).length).toBeGreaterThan(0);
  });
  it('overlays selected rounds for one channel', () => {
    render(<ResultsView results={fixture()} />);
    fireEvent.click(screen.getByRole('checkbox', { name: /overlay round 1/i }));
    fireEvent.click(screen.getByRole('checkbox', { name: /overlay round 2/i }));
    expect(screen.getByTestId('overlay-path-r1')).toBeTruthy();
    expect(screen.getByTestId('overlay-path-r2')).toBeTruthy();
  });
  it('zoom in/out/reset via the tool row and keyboard on the focused chart', () => {
    render(<ResultsView results={fixture()} />);
    const zoom = () => screen.getByRole('status', { name: /zoom/i }).textContent;
    expect(zoom()).toMatch(/1x/);
    fireEvent.click(screen.getByRole('button', { name: /zoom in/i }));
    expect(zoom()).toMatch(/2x/);
    fireEvent.keyDown(screen.getByRole('group', { name: /input charts/i }), { key: '+' });
    expect(zoom()).toMatch(/4x/);
    fireEvent.keyDown(screen.getByRole('group', { name: /input charts/i }), { key: '-' });
    expect(zoom()).toMatch(/2x/);
    fireEvent.click(screen.getByRole('button', { name: /pan right/i }));
    fireEvent.keyDown(screen.getByRole('group', { name: /input charts/i }), { key: 'ArrowLeft' });
    fireEvent.click(screen.getByRole('button', { name: /reset zoom/i }));
    expect(zoom()).toMatch(/1x/);
    expect(screen.getByRole('button', { name: /zoom out/i }).getAttribute('aria-disabled')).toBe('true');
  });
  it('offers a data table fallback with gaps spelled out', () => {
    render(<ResultsView results={fixture()} />);
    fireEvent.click(screen.getByRole('switch', { name: /data table/i }));
    expect(screen.getAllByText('gap').length).toBeGreaterThan(0);
  });
  it('charts have title and desc', () => {
    const { container } = render(<ResultsView results={fixture()} />);
    const svg = container.querySelector('svg[role="img"]')!;
    expect(svg.querySelector('title')?.textContent).toBeTruthy();
    expect(svg.querySelector('desc')?.textContent).toBeTruthy();
  });
  it('entry motion: reveal items play once, then the entering class is dropped', () => {
    const { container } = render(<ResultsView results={fixture()} />);
    const root = container.querySelector('.hist')!;
    expect(root.classList.contains('is-entering')).toBe(true);
    const items = container.querySelectorAll('[data-reveal]');
    expect(items.length).toBeGreaterThanOrEqual(4);
    // jsdom has no AnimationEvent, so React listens for the webkit-prefixed name there; browsers fire animationend.
    fireEvent(items[items.length - 1]!, new Event('webkitAnimationEnd', { bubbles: true }));
    expect(root.classList.contains('is-entering')).toBe(false);
  });
  it('does not mutate input', () => {
    const r = fixture();
    const copy = structuredClone(r);
    render(<ResultsView results={r} />);
    pick(1);
    expect(r).toEqual(copy);
  });
});

describe('overlay fixes', () => {
  it('normalizes rounds without shape by round duration, with an honest label', () => {
    render(<ResultsView results={fixture()} />);
    fireEvent.click(screen.getByRole('checkbox', { name: /overlay round 1/i }));
    fireEvent.click(screen.getByRole('radio', { name: /normalized progress/i, checked: false }));
    expect(screen.getAllByText(/normalized by round duration/i).length).toBeGreaterThan(0);
    // round 1: t=400ms of 400ms duration => last x at 1.00, not 0.4 seconds
    fireEvent.click(screen.getByRole('switch', { name: /data table/i }));
    const tbl = screen.getByText(/brake overlay values/i).closest('table')!;
    expect(tbl.textContent).toMatch(/1(?!\.)/);
    expect(tbl.textContent).not.toMatch(/0\.4(?!\d)/);
  });
  it('overlay table gives each series its own coordinates', () => {
    render(<ResultsView results={fixture()} />);
    fireEvent.click(screen.getByRole('checkbox', { name: /overlay round 1/i }));
    fireEvent.click(screen.getByRole('checkbox', { name: /overlay round 2/i }));
    fireEvent.click(screen.getByRole('switch', { name: /data table/i }));
    const tbl = screen.getByText(/brake overlay values/i).closest('table')!;
    const heads = [...tbl.querySelectorAll('thead tr:nth-child(2) th')].map((h) => h.textContent);
    expect(heads.filter((h) => h === 'x').length).toBeGreaterThanOrEqual(3);
    // round 2 is sampled at 1 s, 2 s, 3 s; its row 2 must show x=1 beside value 50, not round 1's 0.1 s
    const row = [...tbl.querySelectorAll('tbody tr')][1].textContent!;
    expect(row).toMatch(/0\.1/);
    expect(row).toMatch(/1.*50/);
  });
});

describe('summaryText', () => {
  it('summarises a round', () => {
    const t = summaryText(fixture(), 1);
    expect(t).toMatch(/round 1/i);
    expect(t).toMatch(/brake/i);
    expect(t).toMatch(/4\.2 points/);
    expect(t).not.toMatch(/score|grade|overall/i);
  });
  it('says timing not applicable', () => {
    expect(summaryText(fixture(), 2)).toMatch(/timing is not applicable/i);
  });
  it('summarises the session including consistency', () => {
    const t = summaryText(fixture());
    expect(t).toMatch(/3 rounds/);
    expect(t).toMatch(/spread of mean error/i);
  });
  it('counts every completed outcome and speaks outcomes in words', () => {
    expect(summaryText(fixture())).toMatch(/3 rounds, 2 completed/);
    expect(summaryText(fixture(), 1)).toMatch(/^Round 1: completed\./);
    expect(summaryText(fixture(), 3)).toMatch(/invalid, input source lost/);
    expect(summaryText(fixture(), 3)).not.toMatch(/invalidSourceLost/);
  });
  it('stays short enough to hear eyes-free: per axis mean error, named start delay, mean-error consistency only', () => {
    const r = fixture();
    const extra = (id: string, axis: 'brake' | 'steering' | 'throttle', value: number, unit = 's') =>
      ({ id, label: `long label for ${id}`, axis, value, unit, better: 'n/a' as const, applicable: true, formulaVersion: 'v1' });
    r.rounds[0]!.timing = [extra('timing.startDelay', 'brake', -0.04), extra('timing.endDelay', 'brake', 0.2), extra('timing.phaseTransition', 'brake', 0.1)];
    r.rounds[0]!.smoothness.push(extra('smoothness.hold.jitter', 'brake', 0.4, 'pp'));
    r.consistency.push(extra('consistency.accuracy.p95', 'brake', 9, 'pp'), extra('consistency.smoothness.hold.jitter', 'brake', 1, 'pp'));
    const round = summaryText(r, 1);
    expect(round).toBe('Round 1: completed. Brake mean error 4.2 points, start delay 0 seconds. Throttle mean error 1.5 points.');
    const session = summaryText(r);
    expect(session).toBe('Session finished: 3 rounds, 2 completed. Round to round spread of mean error: brake 1.2 points. 2 suggestions on screen.');
  });
  it('uses singular units and counts for 1', () => {
    const r = fixture();
    r.rounds[0]!.accuracy[0] = { ...r.rounds[0]!.accuracy[0]!, value: 1 };
    r.rounds[0]!.timing = [{ ...r.rounds[0]!.timing[0]!, axis: 'brake', value: 1 }];
    r.recommendations = r.recommendations.slice(0, 1);
    r.consistency[0] = { ...r.consistency[0]!, value: 1 };
    expect(summaryText(r, 1)).toMatch(/Brake mean error 1 point, start delay 1 second\. Throttle mean error 1\.5 points\./);
    expect(summaryText(r)).toMatch(/brake 1 point\. 1 suggestion on screen\.$/);
  });
  it('explains consistency unavailable', () => {
    const r = fixture();
    r.consistency = [{ ...r.consistency[0], applicable: false, value: null, reason: 'needs 2 valid rounds' }];
    expect(summaryText(r)).toMatch(/consistency is not available/i);
  });
});
