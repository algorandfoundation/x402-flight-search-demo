import { config as loadEnv } from 'dotenv';
import express from 'express';
import { fileURLToPath } from 'node:url';
import { x402Facilitator } from '@x402/core/facilitator';
import {
  type PaymentPayload,
  type PaymentRequirements,
  type Network,
  type SettleResponse,
  type VerifyResponse
} from '@x402/core/types';
import { toFacilitatorAvmSigner } from '@x402/avm';
import { ExactAvmScheme } from '@x402/avm/exact/facilitator';
import { DemoSelfPayExactAvmScheme } from './demo-self-pay-scheme.js';
import {
  seedFromMnemonic
} from '@algorandfoundation/algokit-utils/algo25';
import {
  ed25519SigningKeyFromWrappedSecret,
  type WrappedEd25519Seed
} from '@algorandfoundation/algokit-utils/crypto';

loadEnv({ path: fileURLToPath(new URL('../../../.env', import.meta.url)) });

const ALGORAND_TESTNET_CAIP2: Network =
  (process.env.ALGORAND_TESTNET_CAIP2 ??
    'algorand:SGO1GKSzyE7IEPItTxCByw9x8FmnrCDexi9/cOUJOiI=') as Network;

const app = express();
const port = Number(process.env.FACILITATOR_PORT ?? 4022);

app.use(express.json());

async function main(): Promise<void> {
  const mnemonic = process.env.FACILITATOR_AVM_MNEMONIC ?? process.env.AVM_MNEMONIC;
  if (!mnemonic) {
    throw new Error('Missing FACILITATOR_AVM_MNEMONIC or AVM_MNEMONIC');
  }

  const secretKey = await getSecretKeyFromMnemonic(mnemonic);
  const signer = toFacilitatorAvmSigner(secretKey);
  const address = signer.getAddresses()[0];

  const facilitator = new x402Facilitator()
    .onAfterSettle(async (context) => {
      console.log(`[facilitator] settled transaction: ${context.result.transaction}`);
    })
    .onVerifyFailure(async (context) => {
      console.warn('[facilitator] verify failure', context);
    })
    .onSettleFailure(async (context) => {
      console.warn('[facilitator] settle failure', context);
    });

  const allowSelfPayment = process.env.FACILITATOR_ALLOW_SELF_PAYMENT === '1';
  facilitator.register(
    ALGORAND_TESTNET_CAIP2,
    allowSelfPayment ? new DemoSelfPayExactAvmScheme(signer) : new ExactAvmScheme(signer)
  );

  app.get('/health', (_req, res) => {
    res.json({ ok: true, service: 'x402-local-facilitator', address });
  });

  app.get('/supported', (_req, res) => {
    try {
      res.json(facilitator.getSupported());
    } catch (err) {
      res.status(500).json({ error: messageFrom(err) });
    }
  });

  app.post('/verify', async (req, res) => {
    try {
      const { paymentPayload, paymentRequirements } = req.body as {
        paymentPayload?: PaymentPayload;
        paymentRequirements?: PaymentRequirements;
      };

      if (!paymentPayload || !paymentRequirements) {
        res.status(400).json({ error: 'Missing paymentPayload or paymentRequirements' });
        return;
      }

      const response: VerifyResponse = await facilitator.verify(
        paymentPayload,
        paymentRequirements
      );
      res.json(response);
    } catch (err) {
      res.status(500).json({ error: messageFrom(err) });
    }
  });

  app.post('/settle', async (req, res) => {
    try {
      const { paymentPayload, paymentRequirements } = req.body as {
        paymentPayload?: PaymentPayload;
        paymentRequirements?: PaymentRequirements;
      };

      if (!paymentPayload || !paymentRequirements) {
        res.status(400).json({ error: 'Missing paymentPayload or paymentRequirements' });
        return;
      }

      const response: SettleResponse = await facilitator.settle(
        paymentPayload,
        paymentRequirements
      );
      res.json(response);
    } catch (err) {
      const message = messageFrom(err);
      if (message.includes('Settlement aborted:')) {
        res.json({
          success: false,
          transaction: '',
          errorReason: message.replace('Settlement aborted: ', ''),
          network: req.body?.paymentPayload?.network ?? 'unknown'
        } satisfies SettleResponse);
        return;
      }
      res.status(500).json({ error: message });
    }
  });

  app.listen(port, () => {
    console.log(`Local facilitator listening on http://localhost:${port}`);
    console.log(`Local facilitator account: ${address}`);
    if (allowSelfPayment) {
      console.warn('Local facilitator self-payment mode is enabled for demo use only.');
    }
  });
}

function messageFrom(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

async function getSecretKeyFromMnemonic(mnemonic: string): Promise<string> {
  const seed = seedFromMnemonic(mnemonic);
  const seedCopy = new Uint8Array(seed);
  const wrappedSeed: WrappedEd25519Seed = {
    unwrapEd25519Seed: async () => seed,
    wrapEd25519Seed: async () => {}
  };
  const wrappedSecret = await ed25519SigningKeyFromWrappedSecret(wrappedSeed);
  return Buffer.concat([
    Buffer.from(seedCopy),
    Buffer.from(wrappedSecret.ed25519Pubkey)
  ]).toString('base64');
}

void main().catch((err) => {
  console.error(messageFrom(err));
  process.exit(1);
});
