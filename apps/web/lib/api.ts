import 'server-only';

export function serverApi(path: string, cookie?: string) {
  const destination = process.env.EVENTSEAT_API_ORIGIN ?? 'http://127.0.0.1:3001';
  return fetch(new URL(path, destination), {
    cache: 'no-store',
    signal: AbortSignal.timeout(4000),
    ...(cookie ? { headers: { Cookie: cookie } } : {}),
  });
}
