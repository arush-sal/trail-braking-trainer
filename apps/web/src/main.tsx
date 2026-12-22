import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { isPhone } from './phone/isPhone';
import './styles/tokens.css';
import './styles/components.css';
import './styles/app.css';
import './styles/train.css';
import './styles/device.css';
import './styles/history.css';
import './styles/pages.css';

// Phones get the light shell; the training app (and its WASM core) is a separate chunk that only
// desktop-class devices load (R-039).
const root = createRoot(document.getElementById('root')!);
if (isPhone()) {
  void import('./phone/PhoneShell').then(({ PhoneShell }) => root.render(<StrictMode><PhoneShell /></StrictMode>));
} else {
  void import('./app/App').then(({ App }) => root.render(<StrictMode><App /></StrictMode>));
}
