import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { search } from './api.js';
import './styles.css';

function App() {
  const [message, setMessage] = useState('Find a one-way flight from Denver to Boston on July 12.');
  const [output, setOutput] = useState<unknown>(null);

  async function runSearch() {
    const result = await search(message);
    setOutput(result);
  }

  return (
    <main>
      <h1>x402 Flight Scaffold</h1>
      <textarea value={message} onChange={(event) => setMessage(event.target.value)} />
      <div className="actions">
        <button onClick={runSearch}>Search</button>
      </div>
      <pre>{JSON.stringify(output, null, 2)}</pre>
    </main>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
