import { createRoot } from 'react-dom/client';
import { App } from './App.js';
import './styles.css';

// NOTE: intentionally NOT wrapped in <StrictMode>. StrictMode double-invokes
// effects in dev, which would run the transport's async generator twice and
// double-append trace steps. The component is StrictMode-safe in principle
// (the effect's `cancelled` guard handles re-runs), but the default dev demo
// reads cleaner without the doubled stream.
createRoot(document.getElementById('root')!).render(<App />);
