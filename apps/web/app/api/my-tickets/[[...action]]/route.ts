import { commerceProxy } from '../../../../lib/commerce-proxy';

const uuid = '[\\da-f]{8}(?:-[\\da-f]{4}){3}-[\\da-f]{12}';
const mutation = new RegExp(`^(?:${uuid}/transfer|transfers/${uuid}/(?:accept|cancel))$`, 'i');

export async function POST(request: Request, context: { params: Promise<{ action?: string[] }> }) {
  const path = (await context.params).action?.join('/') ?? '';
  if (!mutation.test(path)) return Response.json({ error: 'not_found' }, { status: 404 });
  return commerceProxy(request, '/api/my-tickets/' + path);
}
