import cors from 'cors';
import express from 'express';
import { config } from './config.js';
import { searchFlights } from './flights.js';
import { interpretMessage } from './interpret.js';
import { requirePayment } from './payment.js';

const app = express();

app.use(cors({ origin: config.clientOrigin }));
app.use(express.json());

app.post('/api/search', requirePayment, async (req, res, next) => {
  try {
    const body = req.body as { message?: string };
    if (!body.message) {
      res.status(400).json({ error: 'message is required' });
      return;
    }

    const query = await interpretMessage(body.message);
    res.json({
      query,
      result: await searchFlights(query)
    });
  } catch (error) {
    next(error);
  }
});

app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  console.error(error);
  res.status(500).json({ error: error instanceof Error ? error.message : 'Internal server error' });
});

app.listen(config.port, () => {
  console.log(`Scaffold API listening on http://localhost:${config.port}`);
});
