import Link from 'next/link';
import { headers } from 'next/headers';
import { notFound, redirect } from 'next/navigation';
import type { PublicEvent } from '../../../../../../packages/contracts/src/discovery';
import { serverApi } from '../../../../lib/api';
import { EventHeader, publicEventDate } from '../../../discover-ui';
import { Checkout } from './checkout';

const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;

export default async function CheckoutPage({ params }: { params: Promise<{ event: string; reservation: string }> }) {
  const { event, reservation } = await params;
  if (!uuid.test(event) || !uuid.test(reservation)) notFound();
  const cookie = (await headers()).get('cookie') ?? undefined;
  const [session, details] = await Promise.all([
    serverApi('/api/auth/session', cookie).catch(() => null),
    serverApi(`/api/discover/${event}`).catch(() => null),
  ]);
  if (session?.status === 401) redirect('/sign-in');
  if (details?.status === 404) notFound();
  const info: PublicEvent | null = details?.ok ? await details.json() : null;
  const buyer: { email: string } | null = session?.ok ? await session.json() : null;
  return <><EventHeader /><main className="discover-shell commerce-shell">
    <nav aria-label="Checkout progress" className="checkout-steps">
      <Link href={`/events/${event}/tickets`}>Select seats</Link><span aria-current="step">Checkout</span><span>Payment</span><span>Tickets</span>
    </nav>
    <h1>Checkout</h1>
    {info && buyer ? <Checkout event={event} reservation={reservation} title={info.title}
      venue={`${info.venue}, ${info.city}`} date={publicEventDate(info)} email={buyer.email} />
      : <p role="alert">Checkout is temporarily unavailable. Reload to try again.</p>}
  </main></>;
}
