import 'dotenv/config';
import express from 'express';

const app = express();
const port = Number(process.env.FACILITATOR_PORT ?? 8788);

app.use(express.json());

app.get('/health', (_req, res) => {
  res.json({ ok: true, service: 'x402-facilitator-scaffold' });
});

app.post('/verify', (_req, res) => {
  // TODO: Add facilitator verification implementation here.
  res.status(501).json({ error: 'facilitator verification not implemented' });
});

app.post('/settle', (_req, res) => {
  // TODO: Add settlement implementation here.
  res.status(501).json({ error: 'facilitator settlement not implemented' });
});

app.listen(port, () => {
  console.log(`Facilitator scaffold listening on http://localhost:${port}`);
});
