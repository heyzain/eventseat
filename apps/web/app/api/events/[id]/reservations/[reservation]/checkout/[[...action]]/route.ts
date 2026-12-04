import { commerceProxy } from '../../../../../../../../lib/commerce-proxy';

const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;

async function checkout(request: Request, context: { params: Promise<{ id: string; reservation: string; action?: string[] }> }) {
  const { id, reservation, action } = await context.params;
  if (!uuid.test(id) || !uuid.test(reservation) || (action && (action.length !== 1 || action[0] !== 'quote'))) {
    return Response.json({ error: 'not_found' }, { status: 404 });
  }
  return commerceProxy(request, `/api/events/${id}/reservations/${reservation}/checkout${action ? '/quote' : ''}`);
}

export { checkout as GET, checkout as POST };
