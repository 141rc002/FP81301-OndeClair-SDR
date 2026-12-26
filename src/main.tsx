import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import { WeatherStationModal } from './components/WeatherStationModal.tsx';
import './index.css';

// Register Google Maps quota / auth error listeners before React mounts
(window as unknown as { gm_authFailure?: () => void }).gm_authFailure = () => {
  window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
};

const origConsoleError = console.error;
console.error = (...args: unknown[]) => {
  origConsoleError.apply(console, args);
  const msg = args.map((a) => String(a)).join(' ');
  if (msg.includes('OverQuotaMapError') || msg.includes('QuotaExceededError')) {
    window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
  }
};

const isStandaloneWeather = new URLSearchParams(window.location.search).get('view') === 'meteo';

if (isStandaloneWeather) {
  document.title = 'Station Météo & Propagation · Saint-Pierre-et-Miquelon (FP81301)';
  createRoot(document.getElementById('root')!).render(
    <WeatherStationModal
      open
      standalone
      onClose={() => {
        window.location.href = '/';
      }}
    />
  );
} else {
  createRoot(document.getElementById('root')!).render(<App />);
}
