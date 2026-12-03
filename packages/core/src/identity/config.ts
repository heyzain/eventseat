const exampleKey = 'eventseat-local-example-key-change-before-deploy';

export function accountConfig(env: NodeJS.ProcessEnv) {
  const url = new URL(env.WEB_ORIGIN ?? 'http://127.0.0.1:3000');
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if (url.href !== url.origin + '/' || (!local && url.protocol !== 'https:') ||
      (url.protocol !== 'http:' && url.protocol !== 'https:')) {
    throw new Error('WEB_ORIGIN must be an HTTPS origin or a loopback HTTP origin');
  }
  const key = env.ACCOUNT_MAIL_KEY;
  if (!key || Buffer.byteLength(key) < 32 || ((!local || env.NODE_ENV === 'production') && key === exampleKey)) {
    throw new Error('ACCOUNT_MAIL_KEY requires at least 32 bytes and a private production value');
  }
  return { origin: url.origin, key, local };
}
