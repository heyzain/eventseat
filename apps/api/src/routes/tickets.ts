import type { IncomingMessage } from 'node:http';
import type { walletStore } from '../../../../packages/db/src/wallet-store.ts';

export async function ticketsRoute(request: IncomingMessage, path: string, wallet: ReturnType<typeof walletStore>,
  buyer: () => Promise<string>, body: (request: IncomingMessage) => Promise<Record<string, unknown>>,
  identifier: (value: unknown) => string) {
  if (request.method === 'GET' && path === '/api/my-tickets') return wallet.list(await buyer());
  const ticket = /^\/api\/my-tickets\/([^/]+)\/(credential|transfer)$/.exec(path);
  if (ticket && request.method === 'GET' && ticket[2] === 'credential') {
    return { token: await wallet.credential(identifier(ticket[1]), await buyer()) };
  }
  if (ticket && request.method === 'POST' && ticket[2] === 'transfer') {
    const actor = await buyer();
    return wallet.startTransfer(identifier(ticket[1]), actor, (await body(request)).email, request.headers['idempotency-key']);
  }
  const transfer = /^\/api\/my-tickets\/transfers\/([^/]+)\/(accept|cancel)$/.exec(path);
  if (transfer && request.method === 'POST') {
    const actor = await buyer();
    const id = identifier(transfer[1]);
    return transfer[2] === 'accept' ? wallet.acceptTransfer(id, actor) : wallet.cancelTransfer(id, actor);
  }
  return null;
}
