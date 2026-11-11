import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { HttpError } from './listing-details.mjs';
import { openJsonStore } from './store.mjs';

const deriveKey = promisify(scrypt);
const cookieName = 'sylon_session';
const sessionLifetime = 12 * 60 * 60 * 1000;
const inviteLifetime = 72 * 60 * 60 * 1000;
const attemptWindow = 15 * 60 * 1000;
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
const dummySalt = randomBytes(16).toString('hex');
const dummyDigest = randomBytes(32);

function digest(value) {
  return createHash('sha256').update(value).digest('hex');
}

function token() {
  return randomBytes(32).toString('base64url');
}

function emailAddress(value) {
  const email = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : '';
}

function validPassword(value) {
  return typeof value === 'string' && value.length >= 12 && value.length <= 256;
}

function passwordKey(password, salt) {
  return deriveKey(password, Buffer.from(salt, 'hex'), 32, { N: 65536, r: 8, p: 1, maxmem: 80 * 1024 * 1024 });
}

function sessionToken(request) {
  const cookie = request.headers.cookie?.split(';').map(part => part.trim()).find(part => part.startsWith(cookieName + '='));
  const value = cookie?.slice(cookieName.length + 1);
  return tokenPattern.test(value ?? '') ? value : '';
}

function accountInfo(account) {
  return { id: account.id, email: account.email, name: account.name, workspaceId: account.workspaceId };
}

function sessionInfo(account, session) {
  return { mode: 'pilot', account: accountInfo(account), expiresAt: new Date(session.expiresAt).toISOString() };
}

function startSession(state, account, now) {
  const value = token();
  const session = { hash: digest(value), accountId: account.id, expiresAt: now + sessionLifetime };
  state.sessions = state.sessions.filter(row => row.expiresAt > now);
  state.sessions.push(session);
  return { token: value, info: sessionInfo(account, session) };
}

export async function openAccounts(directory, { adminToken, secure }) {
  if (typeof adminToken !== 'string' || adminToken.length < 32 || /\s/.test(adminToken)) {
    throw new Error('Set SYLON_PILOT_ADMIN_TOKEN to a random token of at least 32 characters.');
  }
  const adminDigest = Buffer.from(digest(adminToken), 'hex');
  const store = await openJsonStore(directory, 'accounts', () => ({ accounts: [], invites: [], sessions: [] }));
  const attempts = new Map();
  let pendingPasswords = 0;

  async function checkPassword(password, salt) {
    if (pendingPasswords >= 3) throw new HttpError(429, 'Sign-in is busy. Try again shortly.');
    pendingPasswords += 1;
    try {
      return await passwordKey(password, salt);
    } finally {
      pendingPasswords -= 1;
    }
  }

  function cookie(value, seconds) {
    return cookieName + '=' + value + '; Path=/; HttpOnly; SameSite=Strict; Max-Age=' + seconds + (secure ? '; Secure' : '');
  }

  return {
    requireAdmin(request) {
      const header = request.headers.authorization ?? '';
      const supplied = header.startsWith('Bearer ') ? header.slice(7) : '';
      if (!supplied || !timingSafeEqual(Buffer.from(digest(supplied), 'hex'), adminDigest)) {
        throw new HttpError(403, 'Operator access required.');
      }
    },
    session(request) {
      const value = sessionToken(request);
      if (!value) return null;
      const { accounts, sessions } = store.snapshot();
      const session = sessions.find(row => row.hash === digest(value) && row.expiresAt > Date.now());
      const account = session && accounts.find(row => row.id === session.accountId && !row.revokedAt);
      return account ? sessionInfo(account, session) : null;
    },
    activeWorkspace(id) {
      return store.snapshot().accounts.some(row => row.workspaceId === id && !row.revokedAt);
    },
    sessionCookie(value) {
      return cookie(value, Math.floor(sessionLifetime / 1000));
    },
    clearCookie: cookie('', 0),
    list() {
      return store.snapshot().accounts.map(account => ({ ...accountInfo(account), revokedAt: account.revokedAt ?? null }));
    },
    async invite(data) {
      const email = emailAddress(data.email);
      if (!email) throw new HttpError(400, 'Enter a valid email address.');
      const value = token();
      const now = Date.now();
      const expiresAt = now + inviteLifetime;
      await store.update(state => {
        if (state.accounts.some(account => account.email === email)) throw new HttpError(409, 'An account already exists for this email.');
        state.invites = state.invites.filter(row => row.expiresAt > now && row.email !== email);
        state.invites.push({ hash: digest(value), email, expiresAt });
      });
      return { token: value, email, expiresAt: new Date(expiresAt).toISOString() };
    },
    async accept(data) {
      if (typeof data.token !== 'string' || !tokenPattern.test(data.token)) throw new HttpError(400, 'This invite is invalid or expired.');
      const name = typeof data.name === 'string' ? data.name.trim() : '';
      if (!name || name.length > 100) throw new HttpError(400, 'Enter a name of 1 to 100 characters.');
      if (!validPassword(data.password)) throw new HttpError(400, 'Choose a password of 12 to 256 characters.');
      const inviteHash = digest(data.token);
      const matchesInvite = row => row.hash === inviteHash && row.expiresAt > Date.now();
      if (!store.snapshot().invites.some(matchesInvite)) throw new HttpError(400, 'This invite is invalid or expired.');
      const salt = randomBytes(16).toString('hex');
      const key = await checkPassword(data.password, salt);
      let result;
      await store.update(state => {
        const invite = state.invites.find(matchesInvite);
        if (!invite) throw new HttpError(400, 'This invite is invalid or expired.');
        const account = { id: randomUUID(), workspaceId: randomUUID(), email: invite.email, name, salt, passwordHash: key.toString('hex') };
        state.invites = state.invites.filter(row => row !== invite);
        state.accounts.push(account);
        result = startSession(state, account, Date.now());
      });
      return result;
    },
    async signIn(data) {
      const email = emailAddress(data.email);
      const invalid = () => new HttpError(401, 'Email or password is incorrect.');
      if (!email || !validPassword(data.password)) throw invalid();
      const now = Date.now();
      for (const [address, record] of attempts) {
        if (now - record.start >= attemptWindow) attempts.delete(address);
      }
      const record = attempts.get(email) ?? { start: now, count: 0 };
      if (record.count >= 8 || (!attempts.has(email) && attempts.size >= 1000)) {
        throw new HttpError(429, 'Too many sign-in attempts. Try again later.');
      }
      record.count += 1;
      attempts.set(email, record);
      const account = store.snapshot().accounts.find(row => row.email === email && !row.revokedAt);
      const expected = account ? Buffer.from(account.passwordHash, 'hex') : dummyDigest;
      const supplied = await checkPassword(data.password, account?.salt ?? dummySalt);
      if (!timingSafeEqual(supplied, expected) || !account) throw invalid();
      let result;
      await store.update(state => {
        const current = state.accounts.find(row => row.id === account.id && !row.revokedAt);
        if (!current) throw invalid();
        result = startSession(state, current, Date.now());
      });
      attempts.delete(email);
      return result;
    },
    async signOut(request) {
      const value = sessionToken(request);
      if (!value) return;
      const hash = digest(value);
      await store.update(state => { state.sessions = state.sessions.filter(row => row.hash !== hash); });
    },
    async revoke(id) {
      await store.update(state => {
        const account = state.accounts.find(row => row.id === id);
        if (!account) throw new HttpError(404, 'Account not found.');
        account.revokedAt ??= new Date().toISOString();
        state.sessions = state.sessions.filter(row => row.accountId !== id);
      });
    }
  };
}
