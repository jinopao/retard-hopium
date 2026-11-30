import crypto from 'crypto';
import { Keypair } from '@solana/web3.js';
import { ENCRYPTION_KEY } from './config';

/**
 * Deterministically derives a unique, permanent 32-byte Ed25519 seed
 * for each Telegram user using HMAC-SHA256 and the server's ENCRYPTION_KEY.
 * Survives all Railway rebuilds and restarts without needing a database.
 */
export function getOrCreateUserWallet(telegramId: number): Keypair {
  if (!ENCRYPTION_KEY) {
    throw new Error('Missing ENCRYPTION_KEY in environment variables');
  }

  const seed = crypto
    .createHmac('sha256', Buffer.from(ENCRYPTION_KEY, 'hex'))
    .update(`hopbot_solana_wallet_v1:${telegramId}`)
    .digest();

  return Keypair.fromSeed(new Uint8Array(seed));
}