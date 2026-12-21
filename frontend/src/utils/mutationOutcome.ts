import { isAxiosError } from 'axios';
import { z } from 'zod';
import { isMutationRecoveryError } from '../api/errors';
import { ApiCooldownError } from '../api/rateLimit';
/** Creates with no server command key must not be replayed after response loss. */
export function uncertainWrite(error: unknown) {
  return Boolean(error) && !(error instanceof ApiCooldownError) && (isMutationRecoveryError(error) || !isAxiosError(error) || !error.response || error.response.status >= 500);
}
export const optionalEmailValid = (value: string) => !value || z.email().safeParse(value).success;
