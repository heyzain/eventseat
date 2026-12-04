import 'server-only';

const forwarded = ['content-type', 'cookie', 'origin', 'idempotency-key'];

export async function commerceProxy(request: Request, path: string) {
  const headers = new Headers();
  for (const key of forwarded) {
    const value = request.headers.get(key);
    if (value) headers.set(key, value);
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = request.body?.getReader();
  try {
    if (reader) {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > 4096) {
          void reader.cancel().catch(() => {});
          return Response.json({ error: 'body_too_large' }, { status: 413 });
        }
        chunks.push(value);
      }
    }
    const api = process.env.EVENTSEAT_API_ORIGIN ?? 'http://127.0.0.1:3001';
    const response = await fetch(new URL(path, api), { headers, method: request.method, cache: 'no-store', redirect: 'error',
      ...(size ? { body: Buffer.concat(chunks, size) } : {}), signal: AbortSignal.any([request.signal, AbortSignal.timeout(6500)]) });
    return new Response(response.body, { status: response.status, headers: {
      'Content-Type': 'application/json', 'Cache-Control': 'no-store',
    } });
  } catch {
    return Response.json({ error: 'connection_lost' }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
  } finally {
    reader?.releaseLock();
  }
}
