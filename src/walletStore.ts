import fs from 'fs';
import path from 'path';
import { Keypair } from '@solana/web3.js';
import bs58 from 'bs58';
import { encryptSecretKey, decryptSecretKey } from './crypto';

const DB_PATH = path.join(__dirname, '..', 'wallets.json');

interface StoredUser {
  telegramId: number;
  publicKey: string;
  encryptedSecret: string;
  createdAt: string;
}

function loadStore(): Record<string, StoredUser> {
  if (!fs.existsSync(DB_PATH)) return {};
  return JSON.parse(fs.readFileSync(DB_PATH, 'utf8'));
}

function saveStore(store: Record<string, StoredUser>) {
  fs.writeFileSync(DB_PATH, JSON.stringify(store, null, 2), 'utf8');
}

export function getOrCreateUserWallet(telegramId: number): Keypair {
  const store = loadStore();
  const key = String(telegramId);

  if (store[key]) {
    const secretBase58 = decryptSecretKey(store[key].encryptedSecret);
    return Keypair.fromSecretKey(bs58.decode(secretBase58));
  }

  const keypair = Keypair.generate();
  const secretBase58 = bs58.encode(keypair.secretKey);
  store[key] = {
    telegramId,
    publicKey: keypair.publicKey.toBase58(),
    encryptedSecret: encryptSecretKey(secretBase58),
    createdAt: new Date().toISOString(),
  };
  saveStore(store);
  return keypair;
}