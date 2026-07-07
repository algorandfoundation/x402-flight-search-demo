import {
  decodeSignedTransaction,
  decodeTransaction,
  isExactAvmPayload,
  type FacilitatorAvmSigner
} from '@x402/avm';
import { ExactAvmScheme } from '@x402/avm/exact/facilitator';
import { encodeTransactionRaw, type SignedTransaction } from '@algorandfoundation/algokit-utils/transact';
import type {
  Network,
  PaymentPayload,
  PaymentRequirements,
  SchemeNetworkFacilitator,
  SettleResponse,
  VerifyResponse
} from '@x402/core/types';

const ERR_FACILITATOR_TRANSFERRING = 'invalid_exact_avm_facilitator_transferring';
const ERR_SETTLE_FAILED = 'invalid_exact_avm_settlement_failed';
const ERR_CONFIRMATION_FAILED = 'invalid_exact_avm_confirmation_failed';
const ERR_INVALID_FEE_PAYER = 'invalid_exact_avm_invalid_fee_payer';

type ExactAvmInternals = {
  decodeTransactionGroup(
    paymentGroup: string[],
    facilitatorAddresses: readonly string[]
  ): { txns: SignedTransaction[] } | { error: VerifyResponse };
  verifyPaymentTransaction(
    stxn: SignedTransaction,
    requirements: PaymentRequirements,
    encodedTxn: string
  ): Promise<VerifyResponse>;
  verifyFeePayerTransaction(txn: SignedTransaction['txn'], groupSize: number): VerifyResponse;
  simulateTransactionGroup(signedTxns: Uint8Array[], network: Network): Promise<VerifyResponse>;
};

/**
 * Demo-only wrapper around the official AVM exact facilitator scheme.
 *
 * The upstream scheme intentionally rejects payments where the facilitator's
 * fee-payer signer is also the payment sender. That is the right production
 * default. For local demos with one shared funded TestNet account, this wrapper
 * preserves the official behavior for every normal case and relaxes only that
 * single guard when explicitly enabled.
 */
export class DemoSelfPayExactAvmScheme implements SchemeNetworkFacilitator {
  readonly scheme = 'exact';
  readonly caipFamily = 'algorand:*';

  private readonly inner: ExactAvmScheme;

  constructor(private readonly signer: FacilitatorAvmSigner) {
    this.inner = new ExactAvmScheme(signer);
  }

  getExtra(network: string): Record<string, unknown> | undefined {
    return this.inner.getExtra(network);
  }

  getSigners(network: string): string[] {
    return this.inner.getSigners(network);
  }

  async verify(payload: PaymentPayload, requirements: PaymentRequirements): Promise<VerifyResponse> {
    const official = await this.inner.verify(payload, requirements);
    if (official.isValid || official.invalidReason !== ERR_FACILITATOR_TRANSFERRING) {
      return official;
    }
    return this.verifySelfPayment(payload, requirements);
  }

  async settle(payload: PaymentPayload, requirements: PaymentRequirements): Promise<SettleResponse> {
    const official = await this.inner.settle(payload, requirements);
    if (official.success || official.errorReason !== ERR_FACILITATOR_TRANSFERRING) {
      return official;
    }

    const verification = await this.verifySelfPayment(payload, requirements);
    if (!verification.isValid) {
      return {
        success: false,
        errorReason: verification.invalidReason,
        errorMessage: verification.invalidMessage,
        transaction: '',
        network: requirements.network,
        payer: verification.payer
      };
    }

    const avmPayload = payload.payload as unknown;
    if (!isExactAvmPayload(avmPayload)) {
      return {
        success: false,
        errorReason: ERR_SETTLE_FAILED,
        errorMessage: 'Payload does not match ExactAvmPayloadV2 format',
        transaction: '',
        network: requirements.network,
        payer: verification.payer
      };
    }

    const { paymentGroup, paymentIndex } = avmPayload;
    const decoded = this.internals().decodeTransactionGroup(paymentGroup, this.signer.getAddresses());
    if ('error' in decoded) {
      return {
        success: false,
        errorReason: ERR_SETTLE_FAILED,
        errorMessage: decoded.error.invalidMessage ?? decoded.error.invalidReason,
        transaction: '',
        network: requirements.network,
        payer: verification.payer
      };
    }

    const prepared = await this.prepareSignedGroup(decoded.txns, paymentGroup, paymentIndex);
    if ('error' in prepared) {
      return {
        success: false,
        errorReason: ERR_SETTLE_FAILED,
        errorMessage: prepared.error.invalidMessage ?? prepared.error.invalidReason,
        transaction: '',
        network: requirements.network,
        payer: verification.payer
      };
    }

    const paymentTxnBytes = prepared.signedTxns[paymentIndex];
    const paymentTxId = decodeSignedTransaction(Buffer.from(paymentTxnBytes).toString('base64')).txn.txId();

    try {
      await this.signer.sendTransactions(prepared.signedTxns, requirements.network);
    } catch (err) {
      return {
        success: false,
        errorReason: ERR_SETTLE_FAILED,
        errorMessage: `Failed to submit transaction: ${messageFrom(err)}`,
        transaction: paymentTxId,
        network: requirements.network,
        payer: verification.payer
      };
    }

    try {
      await this.signer.waitForConfirmation(paymentTxId, requirements.network, 10);
    } catch (err) {
      return {
        success: false,
        errorReason: ERR_CONFIRMATION_FAILED,
        errorMessage: `Transaction submitted but confirmation failed: ${messageFrom(err)}`,
        transaction: paymentTxId,
        network: requirements.network,
        payer: verification.payer
      };
    }

    return {
      success: true,
      transaction: paymentTxId,
      network: requirements.network,
      payer: verification.payer
    };
  }

  private async verifySelfPayment(
    payload: PaymentPayload,
    requirements: PaymentRequirements
  ): Promise<VerifyResponse> {
    const avmPayload = payload.payload as unknown;
    if (!isExactAvmPayload(avmPayload)) {
      return {
        isValid: false,
        invalidReason: 'invalid_exact_avm_payload',
        invalidMessage: 'Payload does not match ExactAvmPayloadV2 format'
      };
    }

    const { paymentGroup, paymentIndex } = avmPayload;
    const decoded = this.internals().decodeTransactionGroup(paymentGroup, this.signer.getAddresses());
    if ('error' in decoded) return decoded.error;

    const paymentCheck = await this.internals().verifyPaymentTransaction(
      decoded.txns[paymentIndex],
      requirements,
      paymentGroup[paymentIndex]
    );
    if (!paymentCheck.isValid) return paymentCheck;

    const prepared = await this.prepareSignedGroup(decoded.txns, paymentGroup, paymentIndex);
    if ('error' in prepared) return prepared.error;

    const simResult = await this.internals().simulateTransactionGroup(
      prepared.signedTxns,
      requirements.network
    );
    if (!simResult.isValid) return simResult;

    return {
      isValid: true,
      payer: decoded.txns[paymentIndex].txn.sender.toString()
    };
  }

  private async prepareSignedGroup(
    decodedTxns: SignedTransaction[],
    paymentGroup: string[],
    paymentIndex: number
  ): Promise<{ signedTxns: Uint8Array[] } | { error: VerifyResponse }> {
    const facilitatorAddresses = this.signer.getAddresses();
    const signedTxns: Uint8Array[] = [];

    for (let i = 0; i < decodedTxns.length; i++) {
      const txn = decodedTxns[i].txn;
      const sender = txn.sender.toString();

      if (i !== paymentIndex && facilitatorAddresses.includes(sender)) {
        const feeCheck = this.internals().verifyFeePayerTransaction(txn, decodedTxns.length);
        if (!feeCheck.isValid) return { error: feeCheck };

        try {
          signedTxns.push(await this.signer.signTransaction(encodeTransactionRaw(txn), sender));
        } catch (err) {
          return {
            error: {
              isValid: false,
              invalidReason: ERR_INVALID_FEE_PAYER,
              invalidMessage: `Failed to sign fee payer transaction: ${messageFrom(err)}`
            }
          };
        }
      } else {
        signedTxns.push(decodeTransaction(paymentGroup[i]));
      }
    }

    return { signedTxns };
  }

  private internals(): ExactAvmInternals {
    return this.inner as unknown as ExactAvmInternals;
  }
}

function messageFrom(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
