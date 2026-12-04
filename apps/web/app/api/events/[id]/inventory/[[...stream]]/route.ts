export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request, context: { params: Promise<{ id: string; stream?: string[] }> }) {
  const { id, stream } = await context.params;
  if (!/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id) ||
    (stream && (stream.length !== 1 || stream[0] !== 'stream'))) {
    return Response.json({ error: 'not_found' }, { status: 404 });
  }
  const origin = process.env.EVENTSEAT_API_ORIGIN ?? 'http://127.0.0.1:3001';
  const url = new URL(`/api/events/${id}/inventory${stream ? '/stream' : ''}`, origin);
  url.search = new URL(request.url).search;
  const cursor = request.headers.get('last-event-id');
  const connect = new AbortController();
  const timer = setTimeout(() => connect.abort(), 5000);
  try {
    const upstream = await fetch(url, {
      cache: 'no-store', signal: AbortSignal.any([request.signal, connect.signal]),
      ...(cursor ? { headers: { 'Last-Event-ID': cursor } } : {}),
    });
    return new Response(upstream.body, { status: upstream.status, headers: {
      'Content-Type': upstream.headers.get('Content-Type') ?? 'application/json',
      'Cache-Control': 'no-store, no-transform',
      'X-Accel-Buffering': 'no',
    } });
  } catch {
    return Response.json({ error: 'inventory_unavailable' }, { status: 503 });
  } finally {
    clearTimeout(timer);
  }
}
