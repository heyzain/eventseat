'use client';

import { useState } from 'react';
import type { FormEvent } from 'react';
import Link from 'next/link';

type Operation = 'sign-in' | 'sign-up' | 'request-reset' | 'resend-verification' | 'verify-email' | 'reset-password';

const copy = {
  'sign-in': { title: 'Sign in', button: 'Sign in', message: 'You are signed in.' },
  'sign-up': { title: 'Create account', button: 'Create account', message: 'Check your email for a verification link.' },
  'request-reset': { title: 'Reset your password', button: 'Send reset link', message: 'If the account is eligible, you will receive a reset link.' },
  'resend-verification': { title: 'Resend verification email', button: 'Send verification link', message: 'If the account is awaiting verification, you will receive a link.' },
  'verify-email': { title: 'Verify your email', button: 'Verify email', message: 'Email verified. You can sign in.' },
  'reset-password': { title: 'Choose a new password', button: 'Update password', message: 'Password updated. Sign in with your new password.' },
};

export function AccountForm({ operation }: { operation: Operation }) {
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState<{ error: boolean; text: string } | null>(null);
  const wantsToken = operation === 'verify-email' || operation === 'reset-password';
  const wantsPassword = operation === 'sign-in' || operation === 'sign-up' || operation === 'reset-password';
  const creatingPassword = wantsPassword && operation !== 'sign-in';
  const content = copy[operation];

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const form = event.currentTarget;
    const input = Object.fromEntries(new FormData(form));
    if (wantsToken) input.token = new URLSearchParams(location.hash.slice(1)).get('token') ?? '';
    setPending(true);
    setFeedback(null);
    try {
      const response = await fetch('/api/auth/' + operation, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
      });
      if (!response.ok) {
        const result = await response.json();
        const message = result.error === 'email_verification_required' ? 'Verify your email before signing in.'
          : result.error === 'invalid_credentials' ? 'Email or password is incorrect.'
            : result.error === 'rate_limited' ? 'Too many attempts. Try again later.'
              : wantsToken && response.status === 400 ? 'This link is invalid or expired.' : 'Unable to complete the request. Try again.';
        setFeedback({ error: true, text: message });
        return;
      }
      form.reset();
      if (wantsToken) history.replaceState(null, '', location.pathname);
      setFeedback({ error: false, text: content.message });
    } catch {
      setFeedback({ error: true, text: 'Could not connect. Try again.' });
    } finally {
      setPending(false);
    }
  }

  return (
    <main className="mx-auto grid min-h-screen w-full max-w-md content-center gap-6 p-6">
      <h1 className="text-3xl font-semibold">{content.title}</h1>
      <form method="post" onSubmit={submit} className="grid gap-4" aria-busy={pending}>
        {!wantsToken && (
          <label className="grid gap-2">
            Email address
            <input className="rounded-lg border border-current p-3" type="email" name="email" autoComplete="email" maxLength={254} required />
          </label>
        )}
        {wantsPassword && (
          <label className="grid gap-2">
            {creatingPassword ? 'New password (at least 15 characters)' : 'Password'}
            <input className="rounded-lg border border-current p-3" type="password" name="password"
              minLength={creatingPassword ? 15 : 1} maxLength={256} autoComplete={creatingPassword ? 'new-password' : 'current-password'} required />
          </label>
        )}
        <button disabled={pending} className="rounded-lg border border-accent px-4 py-3 font-semibold text-accent disabled:opacity-60">
          {pending ? 'Please wait…' : content.button}
        </button>
      </form>
      {feedback && <p role={feedback.error ? 'alert' : 'status'}>{feedback.text}</p>}
      {operation === 'sign-in' && feedback && !feedback.error && <Link href="/account">Open your account</Link>}
      <nav aria-label="Account options" className="flex flex-wrap gap-4 text-sm underline">
        {operation !== 'sign-in' && <Link href="/sign-in">Sign in</Link>}
        {operation === 'sign-in' && <Link href="/sign-up">Create account</Link>}
        {operation === 'sign-in' && <Link href="/forgot-password">Forgot password?</Link>}
        {operation !== 'resend-verification' && <Link href="/resend-verification">Resend verification email</Link>}
      </nav>
    </main>
  );
}
