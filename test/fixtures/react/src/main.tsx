import React from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';

export function renderApp() {
  const container = document.getElementById('root');
  if (container) {
    createRoot(container).render(<App />);
  }
}

renderApp();
