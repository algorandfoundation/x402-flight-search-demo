import type { Request, Response } from 'express';
import { config } from './config.js';

// Throwaway stub type (replaced in a later x402 phase; do not build on this).
type PaymentRequirements = {
  price: string;
  network: string;
  asset: string;
  payTo: string;
  facilitator: string;
};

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
