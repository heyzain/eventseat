import QRCode from 'qrcode';
import tokens from '../../../../../../design-tokens.json';
import { serverApi } from '../../../../lib/api';

export const runtime = 'nodejs';

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const headers = new Headers({ 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' });
  if (!/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id)) return new Response(null, { status: 404, headers });
  try {
    const source = await serverApi(`/api/my-tickets/${id}/credential`, request.headers.get('cookie') ?? undefined);
    if (!source.ok) return new Response(null, { status: source.status, headers });
    const { token } = await source.json();
    if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) return new Response(null, { status: 502, headers });
    const png = await QRCode.toBuffer(token, { type: 'png', errorCorrectionLevel: 'M', width: 480, margin: 4,
      color: { dark: tokens.color.text.onLightSurface, light: tokens.color.background.ticketPaper } });
    headers.set('Content-Type', 'image/png');
    if (new URL(request.url).searchParams.has('download')) headers.set('Content-Disposition', `attachment; filename="eventseat-${id}.png"`);
    return new Response(new Uint8Array(png), { headers });
  } catch {
    return new Response(null, { status: 503, headers });
  }
}
