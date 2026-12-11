const revisionPattern = /^[a-f0-9]{40}$/;

export type OperatingMode =
  | { mode: 'maintenance'; port: number; revision?: string }
  | { mode: 'normal'; release?: { revision: string; approvedDigest: string } };

export const readOperatingMode = (env: NodeJS.ProcessEnv): OperatingMode => {
  const render = env.RENDER !== undefined || env.RENDER_SERVICE_ID !== undefined || env.RENDER_GIT_COMMIT !== undefined;
  const production = env.NODE_ENV === 'production';
  if ((render && !production) || ![undefined, 'development', 'test', 'production'].includes(env.NODE_ENV)) {
    throw new Error('Invalid server environment');
  }

  const mode = env.EKAVIO_OPERATING_MODE ?? (production ? undefined : 'normal');
  if (mode !== 'maintenance' && mode !== 'normal') {
    throw new Error('An explicit valid production operating mode is required');
  }

  const revision = render ? env.RENDER_GIT_COMMIT : env.EKAVIO_DEPLOYMENT_REVISION;
  if ((production || revision !== undefined) && !revisionPattern.test(revision ?? '')) {
    throw new Error('A valid deployment revision is required');
  }
  if (mode === 'maintenance') {
    const port = Number(env.PORT ?? 5000);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid maintenance port');
    return { mode, port, ...(revision ? { revision } : {}) };
  }

  if (!production) return { mode };
  const approval = env.EKAVIO_NORMAL_RELEASE ?? '';
  const [approvedRevision, approvedDigest, ...rest] = approval.split(':');
  if (approvedRevision !== revision || rest.length || !approvedDigest || !/^[a-f0-9]{64}$/.test(approvedDigest) || !revision) {
    throw new Error('Normal mode requires approval for this deployment revision and migration inventory');
  }
  return { mode, release: { revision, approvedDigest } };
};

export const assertLocalDatabase = (databaseUrl: string): void => {
  const url = new URL(databaseUrl);
  const hostname = url.hostname;
  if (url.searchParams.has('host') || url.searchParams.has('hostaddr')
    || !['localhost', '127.0.0.1', '[::1]', 'postgres'].includes(hostname)) {
    throw new Error('Development and test server startup require a local database');
  }
};
