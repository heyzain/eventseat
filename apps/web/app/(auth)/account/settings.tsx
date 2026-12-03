'use client';

import { useState } from 'react';
import type { FormEvent } from 'react';
import { useRouter } from 'next/navigation';

export function AccountSettings({ initial }: { initial: { email: string; displayName: string | null } }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState('');
  async function change(operation: 'profile' | 'logout', data?: object) {
    if (pending) return;
    setPending(true);
    setMessage('');
    try {
      const response = await fetch('/api/auth/' + operation, {
        method: operation === 'profile' ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        ...(data ? { body: JSON.stringify(data) } : {}),
      });
      if (response.status === 401) {
        router.replace('/sign-in');
      } else if (!response.ok) {
        setMessage('Unable to complete the request. Try again.');
      } else if (operation === 'logout') {
        router.replace('/sign-in');
        router.refresh();
      } else {
        setMessage('Profile saved.');
      }
    } catch {
      setMessage('Unable to connect. Try again.');
    } finally {
      setPending(false);
    }
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    void change('profile', { displayName: data.get('displayName') });
  }

  return (
    <>
      <p>{initial.email}</p>
      <form method="post" onSubmit={submit} className="grid gap-4" aria-busy={pending}>
        <label className="grid gap-2">
          Display name
          <input name="displayName" required maxLength={80} defaultValue={initial.displayName ?? ''} className="rounded-lg border p-3" />
        </label>
        <button disabled={pending} className="rounded-lg border border-accent p-3 text-accent">Save profile</button>
      </form>
      <button className="text-left underline" type="button" disabled={pending} onClick={() => void change('logout')}>Sign out</button>
      <p role="status">{message}</p>
    </>
  );
}
