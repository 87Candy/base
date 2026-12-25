import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { registerPWA } from './services/pwa';
import './index.css';

registerPWA();

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
