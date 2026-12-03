import Link from 'next/link';

export default function Home() {
  return (
    <main className="mx-auto grid min-h-screen max-w-5xl place-content-center p-8">
      <h1 className="text-4xl font-semibold tracking-tight text-accent">EventSeat</h1>
      <Link href="/sign-in" className="mt-4 text-sm underline">Sign in</Link>
    </main>
  );
}
