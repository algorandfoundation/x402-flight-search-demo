import 'dotenv/config';

export const config = {
  port: Number(process.env.PORT ?? 8787),
  clientOrigin: process.env.CLIENT_ORIGIN ?? 'http://localhost:5173',
  facilitatorUrl: process.env.FACILITATOR_URL ?? 'http://localhost:8788',
  network: process.env.NETWORK ?? 'algorand-testnet',
  asset: process.env.PAYMENT_ASSET ?? 'USDC_TESTNET', // replace with testnet asset ID
  priceUsd: process.env.SEARCH_PRICE_USD ?? '0.005',
  merchantAddress: process.env.MERCHANT_ADDRESS ?? 'TODO_ALGORAND_ADDRESS'
};
