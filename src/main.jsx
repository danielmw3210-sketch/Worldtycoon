import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App.jsx';
import { GameProvider } from './context/GameContext.jsx';
import { installApiClient } from './apiClient.js';
import './index.css';

async function mountApplication() {
  const apiBaseUrl = window.numistaDesktop?.getApiBaseUrl
    ? await window.numistaDesktop.getApiBaseUrl()
    : undefined;
  installApiClient(window, apiBaseUrl);
  ReactDOM.createRoot(document.getElementById('root')).render(
    <React.StrictMode>
      <GameProvider>
        <App />
      </GameProvider>
    </React.StrictMode>
  );
}

mountApplication().catch(error => {
  const root = document.getElementById('root');
  if (root) root.textContent = `Worldtycoon could not initialize its API client: ${error.message}`;
});
