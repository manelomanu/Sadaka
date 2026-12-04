import './app.css';
import App from './App.svelte';

const app = new App({ target: document.getElementById('app') });

// PWA: registro del service worker (solo en producción/preview servido).
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  });
}

export default app;
