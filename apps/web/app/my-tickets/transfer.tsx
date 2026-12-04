'use client';

import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';
import type { FormEvent } from 'react';

const label = { send: 'Send transfer invitation', accept: 'Accept ticket', cancel: 'Cancel transfer' };

export function TransferAction({ id, action }: { id: string; action: keyof typeof label }) {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [state, setState] = useState<'idle' | 'pending' | 'complete'>('idle');
  const [message, setMessage] = useState('');
  const busy = useRef(false);
  const attempt = useRef<{ email: string; key: string } | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy.current) return;
    busy.current = true;
    setState('pending');
    setMessage('');
    try {
      const recipient = email.trim().toLowerCase();
      if (attempt.current?.email !== recipient) attempt.current = { email: recipient, key: crypto.randomUUID() };
      const path = action === 'send' ? `${id}/transfer` : `transfers/${id}/${action}`;
      const response = await fetch(`/api/my-tickets/${path}`, { method: 'POST', signal: AbortSignal.timeout(8000),
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': attempt.current.key }, body: JSON.stringify({ email: recipient }) });
      if (!response.ok) {
        const data = await response.json();
        setMessage(data.error === 'recipient_unavailable' ? 'Enter the email of a verified EventSeat account.' : 'This transfer could not be completed.');
        setState('idle');
        return;
      }
      setState('complete');
      router.refresh();
    } catch {
      setMessage('Connection lost. Retry to check your transfer.');
      setState('idle');
    } finally {
      busy.current = false;
    }
  }

  return <form className="commerce-form" onSubmit={submit}>
    {action === 'send' && <label>Recipient email<input type="email" value={email} onChange={(event) => setEmail(event.target.value)}
      required maxLength={254} disabled={state !== 'idle'} /></label>}
    <button type="submit" disabled={state !== 'idle'}>{state === 'pending' ? 'Working…' : label[action]}</button>
    {message && <p role="alert">{message}</p>}
  </form>;
}
