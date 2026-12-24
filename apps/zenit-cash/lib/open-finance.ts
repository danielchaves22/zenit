import api from '@/lib/api';
import { getErrorStatus } from '@/lib/http-error';

export const openFinanceBase = '/financial/open-finance';
export const openFinanceConnectionsPath = `${openFinanceBase}/connections`;
export const openFinanceAccountPath = (id: number | string) => `${openFinanceBase}/accounts/${id}`;

export interface OpenFinanceBalance {
  amount: string;
  cashBalance: string;
  difference: string;
  updatedAt: string | null;
  checkedAt: string;
  source: 'REALTIME' | 'CACHED';
  blocked: string | null;
  invested: string | null;
}

export interface OpenFinanceLink {
  accountId: number;
  connectionId?: number;
  type?: 'CHECKING' | 'SAVINGS' | 'CREDIT_CARD';
  active?: boolean;
  bankName: string;
  maskedNumber: string | null;
  balance: OpenFinanceBalance | null;
}

export interface OpenFinanceConnection {
  id: number;
  bankName: string;
  linkedCount: number;
}

export interface OpenFinanceOption {
  key: string;
  bankName: string;
  name: string;
  maskedNumber: string | null;
  type: 'CHECKING' | 'SAVINGS';
  linked: boolean;
}

export interface OpenFinanceCardOption extends Omit<OpenFinanceOption, 'type'> {
  type: 'CREDIT_CARD';
  connectionId: number;
}

export interface OpenFinanceLinks {
  enabled: boolean;
  links: OpenFinanceLink[];
  connections?: OpenFinanceConnection[];
}

// Only reads Cash's local configuration. All requests to the bank require an explicit action.
export async function getOpenFinanceLinks(signal?: AbortSignal): Promise<OpenFinanceLinks> {
  try {
    const { data } = await api.get<OpenFinanceLinks>(`${openFinanceBase}/links`, { signal });
    return data;
  } catch (error) {
    if (getErrorStatus(error) === 404) return { enabled: false, links: [] };
    throw error;
  }
}
