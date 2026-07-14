import { createRoot } from 'react-dom/client';
import { App } from './App.js';
import { createLiveTransport, replayTransport } from './agentStream.js';
import { createBalanceSource } from './balance.js';
import { DEN_BOS_FIXTURE } from './fixtures.js';
import './styles.css';

// Transport selection lives HERE — the untested entry — so `import.meta.env`
// stays out of App and the component layer (which tests render). Default = LIVE:
// POST the prompt to the proxied /agent/stream SSE endpoint. Set VITE_REPLAY=1
// to run the offline DEN→BOS fixture demo instead (no agent server needed).
const useReplay =
  import.meta.env.VITE_REPLAY === '1' || import.meta.env.VITE_REPLAY === 'true';
const transport = useReplay
  ? replayTransport(DEN_BOS_FIXTURE, { delayMs: 450 })
  : createLiveTransport();

// Live balance polling only in live mode — the replay demo has no agent server.
const balanceSource = useReplay ? undefined : createBalanceSource();

// NOTE: intentionally NOT wrapped in <StrictMode>. StrictMode double-invokes
// effects in dev, which would run the transport's async generator twice and
// double-append trace steps. The component is StrictMode-safe in principle
// (the effect's `cancelled` guard handles re-runs), but the demo reads cleaner
// without the doubled stream.
createRoot(document.getElementById('root')!).render(
  <App transport={transport} balanceSource={balanceSource} />
);
