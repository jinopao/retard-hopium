import {
  Connection,
  Keypair,
  Transaction,
  VersionedTransaction,
} from '@solana/web3.js';
import { SOLANA_RPC_URL } from './config';
import { multiHopper, PreparedTransactions } from './multihopper';

export const connection = new Connection(SOLANA_RPC_URL, 'confirmed');

/**
 * Deserializes a base64 transaction from MultiHopper (supports both Versioned & Legacy),
 * signs it with the user's Keypair, broadcasts it, and waits for confirmation.
 */
export async function signAndBroadcastBase64Tx(
  base64Tx: string,
  signer: Keypair
): Promise<string> {
  const txBuffer = Buffer.from(base64Tx, 'base64');
  let signature: string;

  try {
    // Try VersionedTransaction first
    const versionedTx = VersionedTransaction.deserialize(txBuffer);
    versionedTx.sign([signer]);
    signature = await connection.sendRawTransaction(versionedTx.serialize(), {
      skipPreflight: false,
      maxRetries: 3,
    });
  } catch {
    // Fallback to Legacy Transaction
    const legacyTx = Transaction.from(txBuffer);
    legacyTx.partialSign(signer);
    signature = await connection.sendRawTransaction(legacyTx.serialize(), {
      skipPreflight: false,
      maxRetries: 3,
    });
  }

  const latestBlockhash = await connection.getLatestBlockhash('confirmed');
  await connection.confirmTransaction(
    {
      signature,
      blockhash: latestBlockhash.blockhash,
      lastValidBlockHeight: latestBlockhash.lastValidBlockHeight,
    },
    'confirmed'
  );

  return signature;
}

/**
 * Executes MultiHopper's required broadcast order:
 * 1. Sign & broadcast keeperFundingTx FIRST -> immediately call /confirm-broadcast
 * 2. Sign & broadcast routeInitTxs, orchestratorInitTx, dispersionInitTxs, sessionInitTxs
 * 3. Call /confirm-broadcast with all signatures to trigger deployment
 */
export async function executePreparedBundle(
  transferId: number | string,
  prepared: PreparedTransactions,
  signer: Keypair,
  onProgress?: (stepMessage: string) => Promise<void>
) {
  let keeperFundingSignature: string | undefined;

  // STEP 1: Keeper Funding Transaction First
  if (prepared.keeperFundingTx) {
    if (onProgress) await onProgress('1/3 Signing & broadcasting Keeper Funding transaction...');
    keeperFundingSignature = await signAndBroadcastBase64Tx(
      prepared.keeperFundingTx,
      signer
    );

    // MultiHopper requires routeInitSignatures: [] on the intermediate keeper confirmation
    await multiHopper.confirmBroadcast(transferId, {
      routeInitSignatures: [],
      keeperFundingSignature,
    });
  }

  // STEP 2: Route Init, Orchestrator Init, Dispersion Init, and Session Init
  if (onProgress) await onProgress('2/3 Signing & broadcasting Route & Session initialization bundles...');

  const routeInitSignatures: string[] = [];
  for (const item of prepared.routeInitTxs || []) {
    if (!item) continue;
    const b64 = typeof item === 'string' ? item : item.base64;
    if (!b64) continue;
    const sig = await signAndBroadcastBase64Tx(b64, signer);
    routeInitSignatures.push(sig);
  }

  let orchestratorInitSignature: string | undefined;
  if (prepared.orchestratorInitTx) {
    orchestratorInitSignature = await signAndBroadcastBase64Tx(
      prepared.orchestratorInitTx,
      signer
    );
  }

  const dispersionInitSignatures: string[] = [];
  for (const b64 of prepared.dispersionInitTxs || []) {
    if (!b64) continue;
    const sig = await signAndBroadcastBase64Tx(b64, signer);
    dispersionInitSignatures.push(sig);
  }

  const sessionInitSignatures: string[] = [];
  for (const b64 of prepared.sessionInitTxs || []) {
    if (!b64) continue;
    const sig = await signAndBroadcastBase64Tx(b64, signer);
    sessionInitSignatures.push(sig);
  }

  // STEP 3: Final Confirm Broadcast to trigger Keeper + TRM Screening
  if (onProgress) await onProgress('3/3 Confirming broadcast with MultiHopper Keeper network...');

  const confirmation = await multiHopper.confirmBroadcast(transferId, {
    routeInitSignatures,
    ...(keeperFundingSignature ? { keeperFundingSignature } : {}),
    ...(orchestratorInitSignature ? { orchestratorInitSignature } : {}),
    ...(dispersionInitSignatures.length ? { dispersionInitSignatures } : {}),
    ...(sessionInitSignatures.length ? { sessionInitSignatures } : {}),
  });

  return {
    keeperFundingSignature,
    routeInitSignatures,
    orchestratorInitSignature,
    sessionInitSignatures,
    confirmation,
  };
}