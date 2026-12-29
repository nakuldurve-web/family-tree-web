import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { registerIndiaPack } from '@ft/pack-india';
import { App } from './App';
import { startLocale } from './i18n';
import { startAppearance } from './theme/appearance';
import './theme/fonts.css';
import './theme/palettes.css';
import './styles.css';

startAppearance();
registerIndiaPack();

const root = document.getElementById('root');
if (root) {
  await startLocale();
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
