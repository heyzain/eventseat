import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Pool } from 'pg';
import { mailToken } from '../../../packages/core/src/identity/credentials.ts';
import { captureAccountMail } from '../../../packages/db/src/account-mail.ts';

export function startMailCapture(pool: Pool, directory: string, origin: string, key: string) {
  let running: Promise<void> | undefined;
  const timer = setInterval(() => {
    running ??= (async () => {
      await mkdir(directory, { recursive: true, mode: 0o700 });
      await captureAccountMail(pool, async ({ id, email, purpose }) => {
        const url = new URL(purpose === 'verify' ? '/verify-email' : '/reset-password', origin);
        url.hash = new URLSearchParams({ token: mailToken(id, key) }).toString();
        const file = join(directory, id + '.json');
        await writeFile(file, JSON.stringify({ to: email, purpose, url: url.href }) + '\n', { mode: 0o600 });
      });
    })().catch(() => {
      process.stderr.write('Account mail capture failed.\n');
    }).finally(() => { running = undefined; });
  }, 1000);
  timer.unref();
  return async () => { clearInterval(timer); await running; };
}
