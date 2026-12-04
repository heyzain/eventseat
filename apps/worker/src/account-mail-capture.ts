import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Pool } from 'pg';
import { mailToken } from '../../../packages/core/src/identity/credentials.ts';
import { captureAccountMail, captureReceiptMail } from '../../../packages/db/src/account-mail.ts';

export function startMailCapture(pool: Pool, directory: string, origin: string, key: string) {
  let running: Promise<void> | undefined;
  const timer = setInterval(() => {
    running ??= (async () => {
      await mkdir(directory, { recursive: true, mode: 0o700 });
      const messages = await Promise.allSettled([
        captureAccountMail(pool, async ({ id, email, purpose }) => {
          const url = new URL(purpose === 'verify' ? '/verify-email' : '/reset-password', origin);
          url.hash = new URLSearchParams({ token: mailToken(id, key) }).toString();
          await writeFile(join(directory, id + '.json'), JSON.stringify({ to: email, purpose, url: url.href }) + '\n', { mode: 0o600 });
        }),
        captureReceiptMail(pool, async ({ id, email, order_id, title, total_minor, currency }) => {
          const url = new URL('/my-tickets', origin);
          await writeFile(join(directory, `receipt-${id}.json`), JSON.stringify({ to: email, purpose: 'receipt', url: url.href,
            orderId: order_id, event: title, totalMinor: Number(total_minor), currency }) + '\n', { mode: 0o600 });
        }),
      ]);
      if (messages.some(({ status }) => status === 'rejected')) throw new Error('Mail capture failed');
    })().catch(() => {
      process.stderr.write('Account mail capture failed.\n');
    }).finally(() => { running = undefined; });
  }, 1000);
  timer.unref();
  return async () => { clearInterval(timer); await running; };
}
