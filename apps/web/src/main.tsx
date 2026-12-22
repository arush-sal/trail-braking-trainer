import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './app/App';
import { opened, takeToken } from './features/account/client';
import './styles/tokens.css';
import './styles/components.css';
import './styles/app.css';
import './styles/train.css';
import './styles/device.css';
import './styles/history.css';
import './styles/pages.css';

opened.token = takeToken(); // before anything renders: the address never keeps a sign-in token

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
