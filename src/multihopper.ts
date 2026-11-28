import axios, { AxiosInstance } from 'axios';
import crypto from 'crypto';
import { MH_API_KEY, MH_BASE_URL } from './config';

export interface EstimateRequest {
  tokenMint: string;
  amountRaw: string;
  tokenDecimals: number;
  hops: number;
  arrivalSeconds?: number;
}

export interface EstimateResponse {
  tier: string;
  percentFeeBps: number;
  totalFlatFeeLamports: number;
  requiredSolUpFrontLamports?: number;
  usdEquivalent: number;
}

export interface CreateTransferRequest {
  tokenMint: string;
  amountRaw: string;
  amountTokens: string;
  tokenDecimals: number;
  tokenSymbol: string;
  sourceOwner: string;
  recipientWallet: string;
  hops: number;
  arrivalSeconds: number;
  externalId: string;
}

export interface PreparedTransactions {
  keeperFundingTx: string | null;
  routeInitTxs: Array<{ base64: string } | string>;
  orchestratorInitTx: string | null;
  sessionInitTxs: string[];
  dispersionInitTxs?: string[];
  recentBlockhash: string;
  lastValidBlockHeight: number;
}

export interface PrepareResponse {
  transfer: {
    id: number | string;
    status: string;
    [key: string]: any;
  };
  preparedTxs: PreparedTransactions;
}

export interface ConfirmBroadcastRequest {
  routeInitSignatures: string[];
  keeperFundingSignature?: string;
  orchestratorInitSignature?: string | null;
  sessionInitSignatures?: string[];
  dispersionInitSignatures?: string[];
}

class MultiHopperClient {
  private client: AxiosInstance;

  constructor() {
    this.client = axios.create({
      baseURL: MH_BASE_URL,
      headers: {
        'x-api-key': MH_API_KEY,
        'Content-Type': 'application/json',
      },
      timeout: 30000,
    });
  }

  private idempotencyHeaders() {
    return {
      'Idempotency-Key': crypto.randomUUID(),
    };
  }

  async estimateFees(payload: EstimateRequest): Promise<EstimateResponse> {
    const { data } = await this.client.post('/transfers/estimate', payload, {
      headers: this.idempotencyHeaders(),
    });
    return data;
  }

  async createTransfer(payload: CreateTransferRequest): Promise<any> {
    const { data } = await this.client.post('/transfers', payload, {
      headers: this.idempotencyHeaders(),
    });
    return data.transfer || data;
  }

  async prepareTransfer(transferId: number | string): Promise<PrepareResponse> {
    const { data } = await this.client.post(
      `/transfers/${transferId}/prepare`,
      {},
      { headers: this.idempotencyHeaders() }
    );
    return data;
  }

  async confirmBroadcast(
    transferId: number | string,
    payload: ConfirmBroadcastRequest
  ): Promise<any> {
    const { data } = await this.client.post(
      `/transfers/${transferId}/confirm-broadcast`,
      payload,
      { headers: this.idempotencyHeaders() }
    );
    return data;
  }

  async getTransfer(transferId: number | string): Promise<any> {
    const { data } = await this.client.get(`/transfers/${transferId}`);
    return data.transfer || data;
  }
}

export const multiHopper = new MultiHopperClient();