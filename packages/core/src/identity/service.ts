import { randomUUID } from 'node:crypto';
import type { Principal } from '../access/policy.ts';
import { AccessError, dummyPasswordHash, hashPassword, mailToken, newToken, tokenHash, verifyPassword } from './credentials.ts';

export type Purpose = 'verify' | 'reset';
export interface Account { id: string; passwordHash: string; verified: boolean }
export interface AccountMail { id: string; hash: string; purpose: Purpose; expires: Date }
export interface IdentityStore {
  find(email: string): Promise<Account | undefined>;
  register(email: string, password: string, token: AccountMail): Promise<void>;
  queueMail(user: string, token: AccountMail): Promise<void>;
  consume(hash: string, purpose: Purpose, password?: string): Promise<boolean>;
  createSession(user: string, password: string, hash: string, expires: Date, previous: string | null): Promise<boolean>;
  findSession(hash: string): Promise<Principal | null>;
  deleteSession(hash: string): Promise<void>;
  updateProfile(hash: string, name: string): Promise<boolean>;
}

export function identityService(store: IdentityStore, key: string) {
  function mail(purpose: Purpose) {
    const id = randomUUID();
    return { id, purpose, hash: tokenHash(mailToken(id, key)), expires: new Date(Date.now() + (purpose === 'verify' ? 86400 : 1800) * 1000) };
  }

  return {
    async signUp(email: string, password: string) {
      await store.register(email, await hashPassword(password), mail('verify'));
    },
    async resendVerification(email: string) {
      const account = await store.find(email);
      if (account && !account.verified) await store.queueMail(account.id, mail('verify'));
    },
    async requestReset(email: string) {
      const account = await store.find(email);
      if (account?.verified) await store.queueMail(account.id, mail('reset'));
    },
    async confirm(token: string, purpose: Purpose, password?: string) {
      const accepted = await store.consume(tokenHash(token), purpose, password === undefined ? undefined : await hashPassword(password));
      if (!accepted) throw new AccessError(400, 'invalid_or_expired_token');
    },
    async signIn(email: string, password: string, previous: string | null, seconds: number) {
      const account = await store.find(email);
      const matches = await verifyPassword(password, account?.passwordHash ?? dummyPasswordHash);
      if (!account || !matches) throw new AccessError(401, 'invalid_credentials');
      if (!account.verified) throw new AccessError(403, 'email_verification_required');
      const token = newToken();
      const issued = await store.createSession(account.id, account.passwordHash, tokenHash(token),
        new Date(Date.now() + seconds * 1000), previous ? tokenHash(previous) : null);
      if (!issued) throw new AccessError(401, 'invalid_credentials');
      return token;
    },
    resolveSession: (token: string | null) => token ? store.findSession(tokenHash(token)) : Promise.resolve(null),
    updateProfile: (token: string, name: string) => store.updateProfile(tokenHash(token), name),
    logout: (token: string | null) => token ? store.deleteSession(tokenHash(token)) : Promise.resolve(),
  };
}
