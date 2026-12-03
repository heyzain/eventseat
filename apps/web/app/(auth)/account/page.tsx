import { cookies } from 'next/headers';
import Link from 'next/link';
import { AccountSettings } from './settings';

export default async function Page() {
  const jar = await cookies();
  const session = jar.get('__Host-eventseat_session') ?? jar.get('eventseat_session');
  if (!session) return <main className="mx-auto max-w-md p-6"><Link href="/sign-in">Sign in to view your account</Link></main>;

  const api = process.env.EVENTSEAT_API_ORIGIN ?? 'http://127.0.0.1:3001';
  const response = await fetch(new URL('/api/auth/session', api), {
    headers: { Cookie: session.name + '=' + session.value },
    cache: 'no-store',
    signal: AbortSignal.timeout(3000),
  }).catch(() => null);

  return (
    <main className="mx-auto grid max-w-md gap-6 p-6">
      <h1 className="text-3xl font-semibold">Your account</h1>
      {response?.ok ? <AccountSettings initial={await response.json()} />
        : response?.status === 401 ? <Link href="/sign-in">Session expired. Sign in again.</Link>
          : <p role="alert">Account service is unavailable. Try again shortly.</p>}
    </main>
  );
}
