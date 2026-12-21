import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { registerIndiaPack } from '@ft/pack-india';
import { App } from './App';
import './styles.css';

registerIndiaPack();

const root = document.getElementById('root');
if (root) {
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
