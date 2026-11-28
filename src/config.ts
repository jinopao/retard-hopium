import dotenv from 'dotenv';
dotenv.config();

export const ENV = (process.env.MH_ENV || 'devnet') as 'devnet' | 'mainnet';

export const MH_BASE_URL =
  ENV === 'mainnet'
    ? 'https://multihopper.com/api/v1'
    : 'https://devnet.multihopper.com/api/v1';

export const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || '';
export const MH_API_KEY = process.env.MH_API_KEY || '';
export const SOLANA_RPC_URL =
  process.env.SOLANA_RPC_URL ||
  (ENV === 'mainnet'
    ? 'https://api.mainnet-beta.solana.com'
    : 'https://api.devnet.solana.com');

export const ENCRYPTION_KEY = process.env.ENCRYPTION_KEY || '';
export const PORT = Number(process.env.PORT || 3000);

export interface TokenConfig {
  symbol: string;
  mint: string;
  decimals: number;
}

export const SUPPORTED_TOKENS: Record<string, TokenConfig> = {
  SOL: {
    symbol: 'SOL',
    mint: 'So11111111111111111111111111111111111111112',
    decimals: 9,
  },
  USDC: {
    symbol: 'USDC',
    mint:
      ENV === 'mainnet'
        ? 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
        : '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU', // Devnet USDC
    decimals: 6,
  },
};