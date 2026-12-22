// One dismissible line for touch-first devices (R-039): the full site works on a phone, but training
// works best with a wheel and pedals. Dismissal lasts for this page load (no storage).
import { useState } from 'react';
import { isTouchFirst } from './touch';

export const PHONE_HINT = 'Training works best on a desktop with a wheel and pedals.';

export function PhoneHint({ touchFirst = isTouchFirst() }: { touchFirst?: boolean }) {
  const [shown, setShown] = useState(touchFirst);
  if (!shown) return null;
  return (
    <p role="note" className="phone-hint">
      <span>{PHONE_HINT}</span>
      <button type="button" className="phone-hint__x" aria-label="Dismiss" onClick={() => setShown(false)}>&times;</button>
    </p>
  );
}
