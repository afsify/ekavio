import axios, { AxiosError, type InternalAxiosRequestConfig } from 'axios';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ApiCooldownError, createApiCooldown, retryAfterDeadline, shouldRetryQuery } from '../api/rateLimit';
import { uncertainWrite } from '../utils/mutationOutcome';

const baseURL = 'https://api.example.test/api';
const now = Date.UTC(2026, 0, 1);

function quotaResponse(config: InternalAxiosRequestConfig, scope: string) {
  return new AxiosError('limited', 'ERR_BAD_REQUEST', config, undefined,
    { config, status: 429, statusText: '', data: {}, headers: { 'retry-after': '10', 'x-ekavio-rate-limit-scope': scope } });
}

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(now);
});
afterEach(() => {
  vi.useRealTimers();
  localStorage.clear();
});

it('honors seconds and HTTP dates with a short fallback for invalid values', () => {
  expect(retryAfterDeadline('10', now)).toBe(now + 10_000);
  expect(retryAfterDeadline(new Date(now + 20_000).toUTCString(), now)).toBe(now + 20_000);
  expect(retryAfterDeadline(undefined, now)).toBe(now + 30_000);
  expect(retryAfterDeadline('-1', now)).toBe(now + 30_000);
});

it('shares the API cooldown across transports and tabs without replaying a write', async () => {
  const firstAdapter = vi.fn(async (config: InternalAxiosRequestConfig) => { throw quotaResponse(config, 'api'); });
  const secondAdapter = vi.fn(async (config: InternalAxiosRequestConfig) => ({ config, status: 200, statusText: '', headers: {}, data: {} }));
  const first = axios.create({ baseURL, adapter: firstAdapter });
  const second = axios.create({ baseURL, adapter: secondAdapter });
  createApiCooldown(baseURL)(first);
  createApiCooldown(baseURL)(second);
  await expect(first.get('/services')).rejects.toMatchObject({ response: { status: 429 } });
  const blocked = await second.post('/services').catch(error => error);
  expect(blocked).toBeInstanceOf(ApiCooldownError);
  expect(uncertainWrite(blocked)).toBe(false);
  expect(secondAdapter).not.toHaveBeenCalled();
  await second.post('/auth/logout');
  expect(secondAdapter).toHaveBeenCalledTimes(1);
  vi.setSystemTime(now + 10_000);
  await second.get('/services');
  expect(secondAdapter.mock.calls.map(([config]) => config.url)).toEqual(['/auth/logout', '/services']);
});

it('keeps an auth limit separate from workspace reads and stops automatic 429 retries', async () => {
  const adapter = vi.fn(async (config: InternalAxiosRequestConfig) => {
    if (config.url === '/auth/login') throw quotaResponse(config, 'auth');
    return { config, status: 200, statusText: '', headers: {}, data: {} };
  });
  const client = axios.create({ baseURL, adapter });
  createApiCooldown(baseURL)(client);
  const limited = await client.post('/auth/login').catch(error => error);
  const blocked = await client.post('/auth/refresh').catch(error => error);
  expect(shouldRetryQuery(0, limited)).toBe(false);
  expect(shouldRetryQuery(0, blocked)).toBe(false);
  expect(shouldRetryQuery(0, new Error('temporary failure'))).toBe(true);
  await client.get('/services');
  expect(adapter.mock.calls.map(([config]) => config.url)).toEqual(['/auth/login', '/services']);
});