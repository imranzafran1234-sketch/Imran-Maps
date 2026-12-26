import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';

// Tier 1 Google Maps Platform billing & quota listener
const gmpWindow = window as unknown as {
  gm_authFailure?: () => void;
  __gmpBillingRequired?: boolean;
};

gmpWindow.gm_authFailure = () => {
  gmpWindow.__gmpBillingRequired = true;
  window.dispatchEvent(new CustomEvent('gmp-billing-required'));
};

const origConsoleError = console.error;
console.error = (...args: unknown[]) => {
  const msg = args.map((a) => String(a)).join(' ');
  if (
    msg.includes('BillingNotEnabledMapError') ||
    msg.includes('enable Billing on the Google Cloud Project') ||
    msg.includes('ApiNotActivatedMapError')
  ) {
    gmpWindow.__gmpBillingRequired = true;
    window.dispatchEvent(new CustomEvent('gmp-billing-required'));
    return;
  }
  origConsoleError.apply(console, args);
  if (msg.includes('OverQuotaMapError') || msg.includes('QuotaExceededError')) {
    window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
  }
};

createRoot(document.getElementById('root')!).render(<App />);
