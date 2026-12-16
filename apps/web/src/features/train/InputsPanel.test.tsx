import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import { InputsPanel } from './InputsPanel';

afterEach(cleanup);
const panel = () => within(screen.getByRole('region', { name: 'Inputs' }));
const row = (name: string) => document.querySelector<HTMLElement>(`.irow[data-ch="${name}"]`);

describe('InputsPanel', () => {
  it('shows only the drill channels with big values', () => {
    render(<InputsPanel channels={['brake', 'steering']} values={{ brake: 0.21, steering: 0.22, throttle: 0 }} targets={null} overlap={false} />);
    expect(panel().getByText('Brake')).toBeTruthy();
    expect(row('brake')!.querySelector('.irow__v')!.textContent).toBe('21%');
    expect(row('steering')!.querySelector('.irow__v')!.textContent).toBe('+22%');
    expect(row('throttle')).toBeNull();
  });

  it('renders an unavailable or missing value as n/a, never 0', () => {
    render(<InputsPanel channels={['brake', 'steering', 'throttle']} values={{ brake: null, steering: null, throttle: 0 }} targets={null} overlap={false} />);
    expect(row('brake')!.querySelector('.irow__v')!.textContent).toBe('n/a');
    expect(row('steering')!.querySelector('.irow__v')!.textContent).toBe('n/a');
    expect(row('throttle')!.querySelector('.irow__v')!.textContent).toBe('0%');
    expect(row('brake')!.dataset.na).toBe('1');
  });

  it('overlap reveals the throttle row (outside the drill) and marks it', () => {
    render(<InputsPanel channels={['brake']} values={{ brake: 0.4, steering: null, throttle: 0.3 }} targets={null} overlap />);
    expect(row('throttle')!.dataset.overlap).toBe('1');
    expect(row('throttle')!.querySelector('.irow__v')!.textContent).toBe('30%');
  });

  it('fills gauges through CSS custom properties (CSSOM), never markup style attributes in the HTML', () => {
    render(<InputsPanel channels={['brake']} values={{ brake: 0.5, steering: null, throttle: null }} targets={{ brake: 0.6 }} overlap={false} />);
    const g = row('brake')!.querySelector<HTMLElement>('.pedal')!;
    expect(g.style.getPropertyValue('--v')).toBe('0.500');
    expect(g.style.getPropertyValue('--target')).toBe('0.600');
  });

  it('the steering dial turns its needle by SVG attribute', () => {
    render(<InputsPanel channels={['steering']} values={{ brake: null, steering: -0.5, throttle: null }} targets={{ steering: 0.5 }} overlap={false} />);
    expect(row('steering')!.querySelector('.dial__needle')!.closest('g')!.getAttribute('transform')).toBe('rotate(-60.0 32 32)');
    expect(row('steering')!.querySelector('[data-target]')!.getAttribute('transform')).toBe('rotate(60.0 32 32)');
  });
});
