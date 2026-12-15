import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';

// اعتراض طلبات Fetch العالمية وحقن توكن الحماية تلقائياً لجميع مسارات السيرفر الحساسة
const originalFetch = window.fetch.bind(window);
window.fetch = async (input, init) => {
  const requestUrl = new URL(input instanceof Request ? input.url : input.toString(), window.location.href);
  if (requestUrl.origin !== window.location.origin || !requestUrl.pathname.startsWith("/api/")) return originalFetch(input, init);
  const token = localStorage.getItem("pos_token");
  const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
  if (token && !headers.has("Authorization")) headers.set("Authorization", "Bearer " + token);
  const response = await originalFetch(input, { ...init, headers });
  if (token && response.status === 401 && !requestUrl.pathname.startsWith("/api/auth/") && localStorage.getItem("pos_token") === token) {
    window.dispatchEvent(new Event("pos-logout"));
  }
  return response;
};

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
