import type { PaymentRequirements } from '@x402-flight-scaffold/shared';
import type { Request, Response } from 'express';
import { config } from './config.js';

export function getPaymentRequirements(): PaymentRequirements {
  return {
    network: config.network,
    asset: config.asset,
    price: `$${config.priceUsd}`,
    payTo: config.merchantAddress,
    facilitator: config.facilitatorUrl
  };
}

export function requirePayment(_req: Request, res: Response) {
  res.status(402).json({
    error: 'Payment required',
    paymentRequired: true,
    requirements: getPaymentRequirements()
  });
}
