declare interface PayrollEngineApi {
  parseMinutes(hhmm: any): number | null;
  formatUzs(amount: any, withCurrency?: boolean): string;
  formatHoursDecimal(minutes: any): string;
  formatDurationUz(minutes: any): string;
  maskPaymentNotes(raw: any, isAdmin?: boolean): string;
  toCsvCell(val: any): string;
  computeShiftBreakdown(log: any, exits?: any[], user?: any, settings?: any): any;
  computeEmployeePayroll(params: any): any;
  computeCompanyPayroll(params: any): any;
  buildPayrollCsv(companySummary: any, periodLabel?: string, periodStatus?: string): string;
}

declare interface RealtimeManagerInstance {
  start(): void;
  reconnect(): void;
  stop(): void;
  getStatus(): 'connecting' | 'live' | 'reconnecting' | 'offline';
}

declare interface RealtimeSyncApi {
  createRealtimeManager(options: {
    getClient: () => any;
    getScope: () => {
      userId: string | null;
      isAdmin: boolean;
      fromDate: string | null;
      toDate: string | null;
      dailyDate: string | null;
      todayDate: string | null;
    };
    onSyncRequested: (reason?: string) => Promise<void> | void;
    onStatusChange?: (status: 'connecting' | 'live' | 'reconnecting' | 'offline') => void;
  }): RealtimeManagerInstance;
}

declare var PayrollEngine: PayrollEngineApi;
declare var RealtimeSync: RealtimeSyncApi;

declare interface Window {
  APP_CONFIG?: {
    SUPABASE_URL?: string;
    SUPABASE_ANON_KEY?: string;
    TELEGRAM_BOT_USERNAME?: string;
  };
  Telegram?: {
    WebApp?: any;
  };
  supabase?: {
    createClient: (url: string, key: string, options?: any) => any;
  };
  PayrollEngine: PayrollEngineApi;
  RealtimeSync: RealtimeSyncApi;
}

declare interface Error {
  code?: string;
  details?: any;
}

declare interface EventTarget {
  closest?: (selector: string) => any;
  matches?: (selector: string) => boolean;
  classList?: DOMTokenList;
  id?: string;
  value?: string;
  checked?: boolean;
  dataset?: DOMStringMap;
}

declare interface Element {
  value?: string;
  checked?: boolean;
  disabled?: boolean;
  hidden?: boolean;
  dataset?: DOMStringMap;
}

declare var process: {
  env: Record<string, string | undefined>;
};
