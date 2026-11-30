import { Telegraf, Markup } from 'telegraf';
import express from 'express';
import { LAMPORTS_PER_SOL, PublicKey } from '@solana/web3.js';
import bs58 from 'bs58';
import {
  TELEGRAM_BOT_TOKEN,
  ENV,
  PORT,
  SUPPORTED_TOKENS,
} from './config';
import { getOrCreateUserWallet } from './walletStore';
import { multiHopper } from './multihopper';
import { connection, executePreparedBundle } from './solanaSigner';

if (!TELEGRAM_BOT_TOKEN) {
  throw new Error('Missing TELEGRAM_BOT_TOKEN in .env');
}

const bot = new Telegraf(TELEGRAM_BOT_TOKEN);

// In-memory pending quotes awaiting user button confirmation
interface PendingRoute {
  telegramId: number;
  tokenSymbol: 'SOL' | 'USDC';
  amountTokens: string;
  amountRaw: string;
  recipientWallet: string;
  hops: number;
  arrivalSeconds: number;
}
const pendingRoutes = new Map<string, PendingRoute>();

// Map transferId -> telegramId for webhook push notifications
const transferOwners = new Map<string, number>();

bot.start(async (ctx) => {
  const wallet = getOrCreateUserWallet(ctx.from.id);
  const solBalance = await connection.getBalance(wallet.publicKey);

  await ctx.replyWithMarkdown(
    `*Welcome to HopBot — Discreet Solana Routing (${ENV.toUpperCase()})*\n\n` +
      `Powered by *MultiHopper* & *TRM Labs* on-chain compliance screening.\n\n` +
      `*Your Operational Deposit Wallet:*\n` +
      `\`${wallet.publicKey.toBase58()}\`\n` +
      `*Balance:* ${(Number(solBalance) / LAMPORTS_PER_SOL).toFixed(4)} SOL\n\n` +
      `*Commands:*\n` +
      `• \`/wallet\` — View wallet address & SOL balance\n` +
      `• \`/route <AMOUNT> <SOL|USDC> <RECIPIENT> [HOPS] [SECONDS]\` — Quote & execute a discreet multi-hop transfer\n` +
      `• \`/status <TRANSFER_ID>\` — Check live route & screening status\n` +
      `• \`/export\` — Export your operational private key (DM only)`
  );
});

bot.command('wallet', async (ctx) => {
  const wallet = getOrCreateUserWallet(ctx.from.id);
  const solBalance = await connection.getBalance(wallet.publicKey);

  await ctx.replyWithMarkdown(
    `*Your Operational Solana Wallet (${ENV.toUpperCase()}):*\n` +
      `\`${wallet.publicKey.toBase58()}\`\n\n` +
      `*SOL Balance:* ${(Number(solBalance) / LAMPORTS_PER_SOL).toFixed(5)} SOL\n\n` +
      `_Fund this address with the transfer amount + ~0.02 SOL for hop & TRM screening fees._`
  );
});
/**
 * Usage: /route 1.5 SOL <RecipientPubkey> 7 300
 */
bot.command('route', async (ctx) => {
  try {
    const args = ctx.message.text.split(/\s+/).slice(1);
    if (args.length < 3) {
      return ctx.replyWithMarkdown(
        `*Usage:* \`/route <AMOUNT> <SOL|USDC> <RECIPIENT_ADDRESS> [HOPS=7] [ARRIVAL_SECONDS=300]\`\n\n` +
          `*Example:*\n\`/route 2.5 SOL 8xJ...9kL 7 300\``
      );
    }

    const [amountStr, symbolRaw, recipientWallet, hopsStr, arrivalStr] = args;
    const tokenSymbol = symbolRaw.toUpperCase() as 'SOL' | 'USDC';
    const tokenConfig = SUPPORTED_TOKENS[tokenSymbol];

    if (!tokenConfig) {
      return ctx.reply('Unsupported token. Choose SOL or USDC.');
    }

    // Validate recipient Solana address
    try {
      new PublicKey(recipientWallet);
    } catch {
      return ctx.reply('Invalid recipient Solana wallet address.');
    }

    const amountFloat = parseFloat(amountStr);
    if (isNaN(amountFloat) || amountFloat <= 0) {
      return ctx.reply('Invalid transfer amount.');
    }

    const hops = hopsStr ? parseInt(hopsStr, 10) : 7;
    const arrivalSeconds = arrivalStr ? parseInt(arrivalStr, 10) : 300;
    const amountRaw = Math.round(
      amountFloat * Math.pow(10, tokenConfig.decimals)
    ).toString();

    const quoteMsg = await ctx.reply('Fetching live MultiHopper route quote & screening fees...');

    // 1. Call MultiHopper /transfers/estimate
    const estimate = await multiHopper.estimateFees({
      tokenMint: tokenConfig.mint,
      amountRaw,
      tokenDecimals: tokenConfig.decimals,
      hops,
      arrivalSeconds,
    });

    const quoteId = `${ctx.from.id}_${Date.now()}`;
    pendingRoutes.set(quoteId, {
      telegramId: ctx.from.id,
      tokenSymbol,
      amountTokens: amountStr,
      amountRaw,
      recipientWallet,
      hops,
      arrivalSeconds,
    });

    const flatSolFee = (
      (estimate.requiredSolUpFrontLamports || estimate.totalFlatFeeLamports || 0) /
      LAMPORTS_PER_SOL
    ).toFixed(5);

    await ctx.telegram.editMessageText(
      ctx.chat.id,
      quoteMsg.message_id,
      undefined,
      `*MultiHopper Route Quote Ready*\n\n` +
        `• *Amount:* ${amountStr} ${tokenSymbol} (~$${estimate.usdEquivalent?.toFixed(2) || 'N/A'})\n` +
        `• *Recipient:* \`${recipientWallet}\`\n` +
        `• *Routing Hops:* ${hops} hops\n` +
        `• *Arrival Window:* ~${arrivalSeconds}s\n` +
        `• *Protocol Fee:* ${(estimate.percentFeeBps / 100).toFixed(2)}%\n` +
        `• *Upfront Network + TRM Screening Fee:* ~${flatSolFee} SOL\n\n` +
        `Click confirm below to create, sign, and broadcast your route.`,
      {
        parse_mode: 'Markdown',
        ...Markup.inlineKeyboard([
          Markup.button.callback('✅ Confirm & Route Now', `exec_${quoteId}`),
          Markup.button.callback('❌ Cancel', `cancel_${quoteId}`),
        ]),
      }
    );
  } catch (err: any) {
    const apiErr = err.response?.data?.error?.message || err.message;
    await ctx.reply(`Error quoting route: ${apiErr}`);
  }
});

bot.action(/^cancel_(.+)$/, async (ctx) => {
  const quoteId = ctx.match[1];
  pendingRoutes.delete(quoteId);
  await ctx.editMessageText('Route cancelled.');
});

bot.action(/^exec_(.+)$/, async (ctx) => {
  const quoteId = ctx.match[1];
  const route = pendingRoutes.get(quoteId);

  if (!route || route.telegramId !== ctx.from?.id) {
    return ctx.answerCbQuery('Quote expired or unauthorized.');
  }
  pendingRoutes.delete(quoteId);

  const wallet = getOrCreateUserWallet(ctx.from.id);
  const tokenConfig = SUPPORTED_TOKENS[route.tokenSymbol];

  try {
    await ctx.editMessageText(
      `Creating MultiHopper transfer (${route.amountTokens} ${route.tokenSymbol} across ${route.hops} hops)...`
    );

    // 1. Create the Transfer on MultiHopper
    const created = await multiHopper.createTransfer({
      tokenMint: tokenConfig.mint,
      amountRaw: route.amountRaw,
      amountTokens: route.amountTokens,
      tokenDecimals: tokenConfig.decimals,
      tokenSymbol: route.tokenSymbol,
      sourceOwner: wallet.publicKey.toBase58(),
      recipientWallet: route.recipientWallet,
      hops: route.hops,
      arrivalSeconds: route.arrivalSeconds,
      externalId: `tg_${ctx.from.id}_${Date.now()}`,
    });

    const transferId = created.id;
    transferOwners.set(String(transferId), ctx.from.id);

    // 2. Prepare Transaction Bundles
    await ctx.editMessageText(
      `Transfer #${transferId} created! Preparing transaction bundles...`
    );
    const preparedRes = await multiHopper.prepareTransfer(transferId);

    // 3. Sign & Broadcast in strict sequence
    const result = await executePreparedBundle(
      transferId,
      preparedRes.preparedTxs,
      wallet,
      async (stepMsg) => {
        await ctx.editMessageText(`Transfer #${transferId}: ${stepMsg}`);
      }
    );

    await ctx.editMessageText(
      `*MultiHopper Route Deployed!*\n\n` +
        `• *Transfer ID:* \`${transferId}\`\n` +
        `• *Amount:* ${route.amountTokens} ${route.tokenSymbol}\n` +
        `• *Hops:* ${route.hops} (${route.arrivalSeconds}s window)\n` +
        `• *Keeper Funding Tx:* \`${result.keeperFundingSignature || 'N/A'}\`\n` +
        `• *Status:* \`processing\` (TRM Screening + Keeper execution)\n\n` +
        `Track anytime with \`/status ${transferId}\`.`,
      { parse_mode: 'Markdown' }
    );
  } catch (err: any) {
    const apiErr = err.response?.data?.error?.message || err.message;
    await ctx.editMessageText(`❌ Failed to execute route: ${apiErr}`);
  }
});

bot.command('status', async (ctx) => {
  const transferId = ctx.message.text.split(/\s+/)[1];
  if (!transferId) {
    return ctx.reply('Usage: /status <TRANSFER_ID>');
  }

  try {
    const transfer = await multiHopper.getTransfer(transferId);
    await ctx.replyWithMarkdown(
      `*Transfer #${transfer.id} Status*\n\n` +
        `• *Status:* \`${transfer.status}\`\n` +
        `• *Amount:* ${transfer.amountTokens || ''} ${transfer.tokenSymbol || ''}\n` +
        `• *Hops:* ${transfer.hops || 'N/A'}\n` +
        `• *Recipient:* \`${transfer.recipientWallet || 'N/A'}\``
    );
  } catch (err: any) {
    const apiErr = err.response?.data?.error?.message || err.message;
    await ctx.reply(`Could not fetch transfer: ${apiErr}`);
  }
});

bot.command('export', async (ctx) => {
  if (ctx.chat.type !== 'private') {
    return ctx.reply('For security, /export only works in direct messages.');
  }
  const wallet = getOrCreateUserWallet(ctx.from.id);
  await ctx.replyWithMarkdown(
    `*WARNING: Never share your private key.*\n\n` +
      `Base58 Private Key (Importable into Phantom/Solflare):\n` +
      `\`${bs58.encode(wallet.secretKey)}\``
  );
});

// Express Server for MultiHopper Webhooks
const app = express();
app.use(express.json());
app.get('/', (_req, res) => {
  res.status(200).json({
    status: 'online',
    bot: 'HopBot MultiHopper Router',
    environment: ENV,
  });
});

app.get('/webhooks/multihopper', (_req, res) => {
  res.status(200).json({
    status: 'ready',
    message: 'MultiHopper webhook endpoint is active and awaiting POST events.',
  });
});

// ---> ONLY THIS BLOCK IS UPDATED <---
const EVENT_LABELS: Record<string, string> = {
  'transfer.quote_created': 'Quote Created',
  'transfer.deposit_confirmed': 'Deposit Confirmed on-chain',
  'transfer.processing': 'Processing (TRM Screening & Routing)',
  'transfer.phase_changed': 'Execution Phase Updated',
  'transfer.hop_complete': 'Intermediate Hop Completed',
  'transfer.completed': 'Completed — Funds Arrived at Recipient',
  'transfer.rent_reclaimed': 'Rent Reclaimed to Sender',
  'transfer.failed': 'Failed',
  'transfer.expired': 'Expired',
  'transfer.refunded': 'Refunded',
  'transfer.recoverable': 'Recoverable (Funds Locked in Step Account)',
  'transfer.rescued': 'Rescued to Sender',
};

app.post('/webhooks/multihopper', async (req, res) => {
  const event = req.body;
  console.log('MultiHopper webhook payload:', JSON.stringify(event));

  const transferId = String(
    event?.transferId || event?.data?.transferId || event?.data?.id || event?.id || ''
  );

  const rawEvent =
    event?.event ||
    event?.type ||
    event?.status ||
    event?.data?.status ||
    event?.data?.transfer?.status;

  let displayStatus = rawEvent ? EVENT_LABELS[rawEvent] || rawEvent : '';

  if (!displayStatus && transferId) {
    try {
      const latest = await multiHopper.getTransfer(transferId);
      displayStatus = latest?.status || 'updated';
    } catch {
      displayStatus = 'updated';
    }
  }

  const telegramId = transferOwners.get(transferId);
  if (telegramId) {
    await bot.telegram.sendMessage(
      telegramId,
      `*MultiHopper Update — Transfer #${transferId}*\n*Status:* \`${displayStatus}\``,
      { parse_mode: 'Markdown' }
    );
  }
  res.status(200).json({ received: true });
});

app.listen(PORT, () => {
  console.log(`Webhook server listening on port ${PORT}`);
});

bot.launch().then(() => {
  console.log(`HopBot live on ${ENV.toUpperCase()}!`);
});

process.once('SIGINT', () => bot.stop('SIGINT'));
process.once('SIGTERM', () => bot.stop('SIGTERM'));