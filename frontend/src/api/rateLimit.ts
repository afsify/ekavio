import axios, { type AxiosInstance, type InternalAxiosRequestConfig } from 'axios';

const scopeHeader = 'x-ekavio-rate-limit-scope';
const authPaths = new Set([
  '/auth/login', '/auth/refresh', '/auth/register', '/auth/forgot-password',
  '/auth/reset-password', '/auth/inspect-action', '/auth/verify-email',
  '/auth/email', '/auth/email/resend', '/auth/accept-invitation',
]);
type Scope = 'api' | 'auth';

export class ApiCooldownError extends Error {
  readonly retryAt: number;

  constructor(retryAt: number) {
    super('Too many requests. Wait a moment before trying again.');
    this.retryAt = retryAt;
  }
}

export function retryAfterDeadline(value: unknown, now: number): number {
  const header = typeof value === 'string' ? value.trim() : '';
  const deadline = /^\d+$/.test(header) ? now + Number(header) * 1000
    : /^[A-Za-z]{3}, /.test(header) ? Date.parse(header) : NaN;
  return Number.isSafeInteger(deadline) && deadline >= now ? deadline : now + 30_000;
}

export function shouldRetryQuery(failures: number, error: unknown): boolean {
  return failures < 3 && !axios.isCancel(error) && !(error instanceof ApiCooldownError)
    && !(axios.isAxiosError(error) && error.response?.status === 429);
}

export function createApiCooldown(baseURL: string) {
  const deadlines: Record<Scope, number> = { api: 0, auth: 0 };
  const key = (scope: Scope) => 'ekavio-api-cooldown:' + baseURL + ':' + scope;
  const read = (scope: Scope) => {
    let stored = 0;
    try { stored = Number(globalThis.localStorage?.getItem(key(scope))); } catch { /* Memory fallback. */ }
    return Math.max(deadlines[scope], Number.isSafeInteger(stored) ? stored : 0);
  };
  const record = (scope: Scope, deadline: number) => {
    deadlines[scope] = Math.max(read(scope), deadline);
    try { globalThis.localStorage?.setItem(key(scope), String(deadlines[scope])); } catch { /* Memory fallback. */ }
  };
  function requestPath(config?: InternalAxiosRequestConfig) {
    const url = config?.url;
    if (config?.baseURL !== baseURL || typeof url !== 'string' || !/^\/(?!\/)/.test(url) || url.includes('\\')) return;
    return url.split(/[?#]/, 1)[0];
  }

  return (transport: AxiosInstance) => {
    transport.interceptors.request.use((config) => {
      const path = requestPath(config);
      // Sign-out must still be able to attempt server-side revocation.
      if (!path || path === '/auth/logout') return config;
      const retryAt = Math.max(read('api'), authPaths.has(path) ? read('auth') : 0);
      if (retryAt > Date.now()) throw new ApiCooldownError(retryAt);
      return config;
    });
    transport.interceptors.response.use(undefined, (error: unknown) => {
      if (!axios.isAxiosError(error) || error.response?.status !== 429 || !requestPath(error.config)) throw error;
      const scope = error.response.headers[scopeHeader];
      if (scope === 'api' || scope === 'auth') {
        record(scope, retryAfterDeadline(error.response.headers['retry-after'], Date.now()));
      }
      throw error;
    });
  };
}
