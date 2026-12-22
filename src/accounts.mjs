import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { HttpError } from './listing-details.mjs';
import { openJsonStore } from './store.mjs';
import { accessibleWorkspaces, agencySummary, createAgency, inviteRole, joinAgency, normalizeAgency, updateAgency } from './agency.mjs';
import { actorFor, must, normalizeRole, permissionsFor, roleLabels } from './permissions.mjs';
import { accountEmail } from './account-email.mjs';
import { closeAgencyIn, ownedAgencies, removeAccountIn } from './departure-state.mjs';
import { handOverIn, handOverNews } from './hand-over.mjs';

const deriveKey = promisify(scrypt);
const cookieName = 'sylon_session';
const sessionLifetime = 12 * 60 * 60 * 1000;
const inviteLifetime = 72 * 60 * 60 * 1000;
const attemptWindow = 15 * 60 * 1000;
// How long a Google sign-in counts as proof for closing an agency or deleting an account.
const recentSignIn = 10 * 60 * 1000;
// Sign-ins and new passwords that may be waiting at once: under a minute of work on the smallest host.
export const passwordQueueLimit = 20;
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
const dummySalt = randomBytes(16).toString('hex');
const dummyDigest = randomBytes(32);
const independentlyVerified = account => ['mailbox', 'google', 'operator'].includes(account?.identityProof);

function digest(value) {
  return createHash('sha256').update(value).digest('hex');
}

function token() {
  return randomBytes(32).toString('base64url');
}

function emailAddress(value) {
  return accountEmail(value);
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

function sessionInfo(state, account, session) {
  const workspaces = accessibleWorkspaces(state, account).filter(row => !account.managedOnboarding || row.kind !== 'personal');
  const workspace = workspaces.find(row => row.id === (session.workspaceId ?? account.workspaceId));
  if (!workspace) return null;
  const agency = state.agencies.find(row => row.id === workspace.id);
  // What this member may do, action by action (F6): the app shows only the controls their role allows.
  const permissions = permissionsFor(actorFor({ id: account.id, role: workspace.role, agency: workspace.kind === 'agency' }));
  return { mode: 'pilot', account: { ...accountInfo(account), workspaceId: workspace.id }, workspace, workspaces,
    roleLabel: workspace.kind === 'agency' ? roleLabels[normalizeRole(workspace.role)] : '', permissions,
    handOver: handOverNews(state, agency, account.id),
    onboarding: { required: Boolean(agency?.setupPending), workspaceId: workspace.id },
    expiresAt: new Date(session.expiresAt).toISOString() };
}

function activeSession(state, request, expectedWorkspace) {
  const value = sessionToken(request);
  const session = value && state.sessions.find(row => row.hash === digest(value) && row.expiresAt > Date.now());
  const account = session && state.accounts.find(row => row.id === session.accountId && !row.revokedAt);
  const info = account && (!account.managedOnboarding || independentlyVerified(account)) && sessionInfo(state, account, session);
  const expected = request.headers['x-sylon-workspace'];
  if (!info || (expected !== undefined && expected !== info.workspace.id) || (expectedWorkspace && info.workspace.id !== expectedWorkspace)) {
    throw new HttpError(401, 'Sign in to your workspace.');
  }
  return { session, account, info };
}

// The signed-in person, whether or not their session is in a team (see lobbyInfo).
function signedIn(state, request) {
  const value = sessionToken(request);
  const session = value && state.sessions.find(row => row.hash === digest(value) && row.expiresAt > Date.now());
  const account = session && state.accounts.find(row => row.id === session.accountId && !row.revokedAt);
  return account && (!account.managedOnboarding || independentlyVerified(account)) ? { session, account } : null;
}

// Someone whose agency was closed and who has no other team. Their session opens nothing (activeSession refuses it);
// it only lets them set up a team, move to another one, delete their account or sign out.
function lobbyInfo(state, account) {
  const workspaces = accessibleWorkspaces(state, account).filter(row => !account.managedOnboarding || row.kind !== 'personal');
  return { mode: 'pilot', account: null, expiresAt: null, lobby: { name: account.name, email: account.email, workspaces: workspaces.map(({ id, name }) => ({ id, name })) } };
}

function findInvite(state, value) {
  if (typeof value !== 'string' || !tokenPattern.test(value)) return null;
  const hash = digest(value);
  return state.invites.find(row => row.hash === hash && row.expiresAt > Date.now());
}

function startSession(state, account, now, workspaceId = account.workspaceId) {
  const value = token();
  const session = { hash: digest(value), accountId: account.id, workspaceId, expiresAt: now + sessionLifetime };
  state.sessions = state.sessions.filter(row => row.expiresAt > now);
  state.sessions.push(session);
  return { token: value, info: sessionInfo(state, account, session) ?? (workspaceId === '' ? lobbyInfo(state, account) : null) };
}

export async function openAccounts(directory, { adminToken, secure, onboardingEnabled = false }) {
  if (typeof adminToken !== 'string' || adminToken.length < 32 || /\s/.test(adminToken)) {
    throw new Error('Set SYLON_PILOT_ADMIN_TOKEN to a random token of at least 32 characters.');
  }
  const adminDigest = Buffer.from(digest(adminToken), 'hex');
  const store = await openJsonStore(directory, 'accounts', () => ({ accounts: [], invites: [], sessions: [], agencies: [] }), state => {
    state.agencies ??= [];
    state.closedAgencies ??= [];
    // F6: owners become principals and every agency gets a first branch.
    for (const agency of state.agencies) normalizeAgency(agency);
  });
  const attempts = new Map();
  // One password is worked on at a time and the others wait their turn. Each needs 64 MB and, on a small host, a
  // couple of seconds of processor, so running several together is no quicker and takes memory everyone shares.
  let passwordTurn = Promise.resolve();
  let pendingPasswords = 0;

  async function checkPassword(password, salt) {
    if (pendingPasswords >= passwordQueueLimit) throw new HttpError(429, 'Sign-in is busy. Try again in a minute.');
    pendingPasswords += 1;
    const turn = passwordTurn.then(() => passwordKey(password, salt));
    passwordTurn = turn.catch(() => {});
    try {
      return await turn;
    } finally {
      pendingPasswords -= 1;
    }
  }

  // Counts a password attempt for this address, shared with sign-in, and refuses too many.
  function countAttempt(email, now = Date.now()) {
    for (const [address, record] of attempts) {
      if (now - record.start >= attemptWindow) attempts.delete(address);
    }
    const record = attempts.get(email) ?? { start: now, count: 0 };
    if (record.count >= 8 || (!attempts.has(email) && attempts.size >= 1000)) {
      throw new HttpError(429, 'Too many sign-in attempts. Try again later.');
    }
    record.count += 1;
    attempts.set(email, record);
  }

  // Proof that the person at the keyboard is still the account holder, asked before anything that cannot be undone.
  // Wrong answers are 403, not 401, so the app does not treat them as being signed out.
  async function proveAgain({ session, account }, password) {
    if (!account.passwordHash) {
      if (Date.now() - (session.expiresAt - sessionLifetime) > recentSignIn) {
        throw new HttpError(403, 'For your safety, sign out, sign in with Google again, then do this within 10 minutes.');
      }
      return;
    }
    if (typeof password !== 'string' || !password) throw new HttpError(400, 'Enter your password.');
    const wrong = () => new HttpError(403, 'That password is not correct.');
    countAttempt(account.email);
    if (!validPassword(password)) throw wrong();
    if (!timingSafeEqual(await checkPassword(password, account.salt), Buffer.from(account.passwordHash, 'hex'))) throw wrong();
    attempts.delete(account.email);
  }

  // The signed-in principal of the agency they are in; anyone else is refused before anything about it is read.
  function principalSession(state, request, what, title = 'principal') {
    const { account, session, info } = activeSession(state, request);
    if (info.workspace.kind !== 'agency') throw new HttpError(409, 'Switch to the agency you want to ' + what.split(' the ')[0] + '.');
    must(actorFor({ id: account.id, role: info.workspace.role, agency: true }), 'agency.setup', undefined,
      'Only the agency ' + title + ' can ' + what + '.');
    return { account, session, agency: state.agencies.find(row => row.id === info.workspace.id) };
  }
  // A current account that can sign in: on the hosted service that takes a proved email address or Google account.
  const canTakeOver = person => Boolean(person && !person.revokedAt && (!onboardingEnabled || independentlyVerified(person)));

  // The session and account behind a change to the account itself; refuses a stale tab of another workspace.
  function ownSession(state, request) {
    const found = signedIn(state, request);
    const expected = request.headers['x-sylon-workspace'];
    if (!found || (expected !== undefined && expected !== found.session.workspaceId)) throw new HttpError(401, 'Sign in to your workspace.');
    return found;
  }

  function cookie(value, seconds) {
    return cookieName + '=' + value + '; Path=/; HttpOnly; SameSite=Strict; Max-Age=' + seconds + (secure ? '; Secure' : '');
  }

  // When each member was last active (F4): saved on signed-in requests, at most once a minute per member. Members
  // waiting at the same time are saved in one write. One write each queued up once a few dozen teams were busy, and
  // every request waits its turn behind them.
  const lastTouched = new Map();
  let waiting = [];
  let saving = null;

  async function saveLastActive() {
    while (waiting.length) {
      const batch = waiting;
      waiting = [];
      try {
        await store.update(state => {
          let changed = false;
          for (const entry of batch) {
            const { info, now } = entry;
            const agency = state.agencies.find(row => row.id === info.workspace.id);
            const holder = agency ? agency.members.find(row => row.accountId === info.account.id)
              : state.accounts.find(row => row.id === info.account.id && row.workspaceId === info.workspace.id);
            entry.saved = Boolean(holder) && !(now - Date.parse(holder.lastActiveAt ?? 0) < 60_000);
            if (entry.saved) { holder.lastActiveAt = new Date(now).toISOString(); changed = true; }
          }
          return changed ? undefined : false;
        });
        for (const entry of batch) entry.resolve(entry.saved);
      } catch (error) {
        for (const entry of batch) entry.reject(error);
      }
    }
    saving = null;
  }

  return {
    async touch(info, now = Date.now()) {
      const key = info.workspace.id + '/' + info.account.id;
      if (now - (lastTouched.get(key) ?? -Infinity) < 60_000) return false;
      lastTouched.set(key, now);
      return new Promise((resolve, reject) => {
        waiting.push({ info, now, resolve, reject });
        // A turn later, so requests that arrive together share the write.
        saving ??= new Promise(setImmediate).then(saveLastActive);
      });
    },
    requireAdmin(request) {
      const header = request.headers.authorization ?? '';
      const supplied = header.startsWith('Bearer ') ? header.slice(7) : '';
      if (!supplied || !timingSafeEqual(Buffer.from(digest(supplied), 'hex'), adminDigest)) {
        throw new HttpError(403, 'Operator access required.');
      }
    },
    session(request) {
      try { return activeSession(store.snapshot(), request).info; }
      catch (error) { if (error.status === 401) return null; throw error; }
    },
    assistantScope(request){
      const state=store.snapshot(),{session,account,info}=activeSession(state,request);
      return {session:session.hash,revision:session.scopeRevision??0,agencyRevision:state.agencies.find(row=>row.id===info.workspace.id)?.aiScopeRevision??0,account:account.id,workspace:info.workspace,
        roster:this.routingRoster(info.workspace.id)};
    },
    assistantFingerprint(request){return digest(JSON.stringify(this.assistantScope(request)));},
    activeWorkspace(id) {
      const state = store.snapshot();
      const agency = state.agencies.find(row => row.id === id);
      return state.accounts.some(row => !row.revokedAt && (row.workspaceId === id || agency?.members.some(member => member.accountId === row.id)));
    },
    isInviteActive(value, workspaceId) {
      const invite = findInvite(store.snapshot(), value);
      return Boolean(invite && invite.workspaceId === workspaceId);
    },
    inviteInfo(value) {
      const state = store.snapshot(), invite = findInvite(state, value);
      if (!invite?.workspaceId) throw new HttpError(400, 'This invitation is invalid or expired.');
      const agency = state.agencies.find(row => row.id === invite.workspaceId);
      if (!agency || agency.setupPending) throw new HttpError(400, 'This team is not ready to accept members.');
      return { email: invite.email, workspaceId: invite.workspaceId, name: agency.name, role: invite.role,
        expiresAt: new Date(invite.expiresAt).toISOString(), emailProof: !invite.shared };
    },
    // A link the owner copied could reach anyone, so it no longer proves the invited inbox.
    async markInviteShared(value) {
      await store.update(state => { const invite = findInvite(state, value); if (invite) invite.shared = true; });
    },
    memberEmails(id) {
      const state = store.snapshot();
      const agency = state.agencies.find(row => row.id === id);
      const ids = new Set(agency?.members.map(member => member.accountId) ?? []);
      return state.accounts.filter(row => !row.revokedAt && (ids.has(row.id) || row.workspaceId === id)).map(row => row.email).filter(Boolean);
    },
    // Names for account ids (F4): who an activity entry names, including people who have since left the workspace.
    accountNames(ids) {
      const wanted = new Set(ids);
      return new Map(store.snapshot().accounts.filter(row => wanted.has(row.id) && row.name).map(row => [row.id, row.name]));
    },
    routingRoster(id) {
      const state = store.snapshot();
      const agency = state.agencies.find(row => row.id === id);
      const personal = state.accounts.find(row => row.workspaceId === id && !row.revokedAt);
      const members = agency?.members ?? (personal ? [{ accountId: personal.id, role: 'principal' }] : []);
      return {
        members: members.flatMap(member => {
          const account = state.accounts.find(row => row.id === member.accountId && !row.revokedAt);
          return account ? [{ id: account.id, name: account.name, role: normalizeRole(member.role), branchId: member.branchId ?? '' }] : [];
        }),
        teams: agency?.teams ?? [],
        branches: agency?.branches ?? []
      };
    },
    agency(request) {
      const state = store.snapshot();
      const { account, info } = activeSession(state, request);
      const summary = agencySummary(state, account, info.workspace);
      return summary ? { ...summary, emailInvitations: onboardingEnabled } : summary;
    },
    async switchWorkspace(request, id) {
      await store.update(state => {
        const { session, info } = activeSession(state, request);
        if (!info.workspaces.some(row => row.id === id)) throw new HttpError(404, 'Workspace not found.');
        session.workspaceId = id;
        session.scopeRevision=(session.scopeRevision??0)+1;
        const account = state.accounts.find(row => row.id === session.accountId);
        account.lastWorkspaceId = id;
      });
    },
    async createAgency(request, data) {
      await store.update(state => {
        const { account, session } = activeSession(state, request);
        session.workspaceId = createAgency(state, account.id, data);
        account.lastWorkspaceId = session.workspaceId;
        if (onboardingEnabled) {
          account.managedOnboarding = true;
          state.agencies.find(row => row.id === session.workspaceId).setupPending = true;
        }
      });
    },
    async updateAgency(request, data) {
      await store.update(state => {
        const { account, info } = activeSession(state, request);
        updateAgency(state, account.id, info.workspace.id, data);
        const agency=state.agencies.find(row=>row.id===info.workspace.id);if(agency)agency.aiScopeRevision=(agency.aiScopeRevision??0)+1;
      });
    },
    async inviteAgency(request, data) {
      const email = emailAddress(data.email);
      if (!email) throw new HttpError(400, 'Enter a valid email address.');
      const value = token();
      const now = Date.now();
      const expiresAt = now + inviteLifetime;
      const role = data.role ?? 'agent';
      let existingAccount, branchId;
      await store.update(state => {
        const { account, info } = activeSession(state, request);
        const workspaceId = info.workspace.id;
        if (onboardingEnabled && state.agencies.find(row => row.id === workspaceId)?.setupPending) {
          throw new HttpError(409, 'Finish your team setup before inviting members.');
        }
        branchId = inviteRole(state, account.id, workspaceId, email, role, data.branchId);
        existingAccount = state.accounts.some(row => row.email === email);
        state.invites = state.invites.filter(row => row.expiresAt > now && (row.email !== email || row.workspaceId !== workspaceId));
        state.invites.push({ hash: digest(value), email, role, branchId, workspaceId, expiresAt, invitedBy: account.id });
      });
      return { token: value, email, role, branchId, existingAccount, expiresAt: new Date(expiresAt).toISOString() };
    },
    async join(request, value) {
      await store.update(state => {
        const { account, session } = activeSession(state, request);
        if (onboardingEnabled && !independentlyVerified(account)) throw new HttpError(403, 'Verify your email before joining this team.');
        const invite = findInvite(state, value);
        if (!invite?.workspaceId || invite.email !== account.email) throw new HttpError(400, 'Sign in with the email address on this invite.');
        session.workspaceId = joinAgency(state, account, invite);
        account.lastWorkspaceId = session.workspaceId;
        state.invites = state.invites.filter(row => row !== invite);
      });
    },
    lobby(request) {
      const state = store.snapshot(), found = signedIn(state, request);
      return found?.session.workspaceId === '' ? lobbyInfo(state, found.account) : null;
    },
    closedAgencyIds() { return store.snapshot().closedAgencies.map(row => row.id); },
    // What this person has to prove and what would stand in the way of leaving.
    leaving(request) {
      const state = store.snapshot(), { session, account } = ownSession(state, request);
      const owned = ownedAgencies(state, account.id);
      const current = owned.find(row => row.id === session.workspaceId);
      return { passwordRequired: Boolean(account.passwordHash),
        signInRecent: Date.now() - (session.expiresAt - sessionLifetime) <= recentSignIn,
        current: current ? { id: current.id, name: current.name } : null, owned };
    },
    // Owner only. One change ends every session in the agency, drops its invitations and leaves only its id and the
    // date it closed. The owner keeps a session, for as long as the old one, that is in no team.
    async closeAgency(request, data) {
      const check = state => {
        const { account, session, agency } = principalSession(state, request, 'close the agency', 'owner');
        if (typeof data.name !== 'string' || data.name.trim().normalize() !== agency.name.normalize()) {
          throw new HttpError(400, 'Type the agency name exactly as it is shown.');
        }
        return { account, session, agency };
      };
      const before = check(store.snapshot());
      await proveAgain(before, data.password);
      let result;
      await store.update(state => {
        const { account, session, agency } = check(state);
        if (account.passwordHash !== before.account.passwordHash) throw new HttpError(401, 'Sign in to your workspace.');
        const { id, name } = agency, expiresAt = session.expiresAt;
        closeAgencyIn(state, id, new Date().toISOString());
        const next = startSession(state, account, Date.now(), '');
        state.sessions.at(-1).expiresAt = expiresAt;
        result = { id, name, token: next.token };
      });
      return result;
    },
    // Who the principal can hand the agency to, and what that would change. Principal only.
    handOverFacts(request) {
      const state = store.snapshot();
      const { account, session, agency } = principalSession(state, request, 'hand over the agency');
      const members = agency.members.filter(row => row.accountId !== account.id).flatMap(member => {
        const person = state.accounts.find(row => row.id === member.accountId);
        return canTakeOver(person) ? [{ id: person.id, name: person.name, email: person.email, role: normalizeRole(member.role) }] : [];
      });
      return { id: agency.id, name: agency.name, members, passwordRequired: Boolean(account.passwordHash),
        signInRecent: Date.now() - (session.expiresAt - sessionLifetime) <= recentSignIn,
        adminInvitations: state.invites.filter(row => row.workspaceId === agency.id && row.invitedBy === account.id &&
          row.expiresAt > Date.now() && normalizeRole(row.role) === 'admin').length };
    },
    // Principal only, proved like closing the agency. Checked again in the same update that makes the change, so a
    // hand-over, removal, deletion or closing that got there first wins and nothing here is half done.
    async handOver(request, data) {
      const check = state => {
        const found = principalSession(state, request, 'hand over the agency');
        const { account, agency } = found;
        const member = data?.to !== account.id && agency.members.find(row => row.accountId === data?.to);
        const person = member && state.accounts.find(row => row.id === member.accountId);
        if (!canTakeOver(person)) throw new HttpError(404, 'Choose a current member of your agency.');
        if (typeof data.name !== 'string' || data.name.trim().normalize() !== agency.name.normalize()) {
          throw new HttpError(400, 'Type the agency name exactly as it is shown.');
        }
        return { ...found, person };
      };
      const before = check(store.snapshot());
      await proveAgain(before, data.password);
      let result;
      await store.update(state => {
        const { account, agency, person } = check(state);
        if (account.passwordHash !== before.account.passwordHash) throw new HttpError(401, 'Sign in to your workspace.');
        const at = new Date().toISOString();
        handOverIn(state, agency, account.id, person.id, at);
        result = { id: agency.id, name: agency.name, from: account.id, to: person.id, fromName: account.name, at };
      });
      return result;
    },
    // Deletes the signed-in account. Refused while it is the only owner of an open agency, except one that was never
    // set up (no database, no one else), which goes with it. `forgetEmail` clears the address from mail records first.
    async deleteAccount(request, data, { hasDatabase, forgetEmail }) {
      const check = state => {
        const found = ownSession(state, request);
        const blocking = ownedAgencies(state, found.account.id).filter(row => !row.unused || hasDatabase(row.id));
        if (blocking.length) {
          throw new HttpError(409, 'You are the only owner of ' + blocking.map(row => row.name).join(' and ') +
            '. Hand it over to another member or close it first, in Agency settings, then delete your account.');
        }
        return found;
      };
      const before = check(store.snapshot());
      await proveAgain(before, data.password);
      await forgetEmail(before.account.email);
      let result;
      await store.update(state => {
        const { account } = check(state);
        if (account.passwordHash !== before.account.passwordHash) throw new HttpError(401, 'Sign in to your workspace.');
        result = { id: account.id, agencies: removeAccountIn(state, account.id, new Date().toISOString()) };
      });
      attempts.delete(before.account.email);
      return result;
    },
    // From the session that is in no team: move to another of one's teams, or start setting up a new one.
    async startTeam(request, id) {
      await store.update(state => {
        const { session, account } = ownSession(state, request);
        if (session.workspaceId !== '') return false; // already in a team, such as after a second click
        const lobby = lobbyInfo(state, account).lobby;
        if (id) {
          if (!lobby.workspaces.some(row => row.id === id)) throw new HttpError(404, 'Workspace not found.');
          session.workspaceId = id;
        } else {
          account.managedOnboarding = true;
          session.workspaceId = createAgency(state, account.id, { name: 'Your team' });
          state.agencies.find(row => row.id === session.workspaceId).setupPending = true;
        }
        account.lastWorkspaceId = session.workspaceId;
      });
    },
    sessionCookie(value) {
      return cookie(value, Math.floor(sessionLifetime / 1000));
    },
    clearCookie: cookie('', 0),
    list() {
      return store.snapshot().accounts.map(account => ({ ...accountInfo(account), revokedAt: account.revokedAt ?? null }));
    },
    needsSetup() { return store.snapshot().accounts.length === 0; },
    activeWorkspaceIds() {
      const state = store.snapshot();
      return [...new Set(state.accounts.filter(row => !row.revokedAt).flatMap(account =>
        accessibleWorkspaces(state, account).filter(row => !account.managedOnboarding || row.kind !== 'personal').map(row => row.id)))];
    },
    setupState(request) {
      const state = store.snapshot();
      const { account, info } = activeSession(state, request);
      const agency = state.agencies.find(row => row.id === info.workspace.id);
      return { workspaceId: info.workspace.id, account: accountInfo(account), role: info.workspace.role,
        required: Boolean(agency?.setupPending), name: info.workspace.name };
    },
    async finishSetup(request, name, expectedWorkspace) {
      await store.update(state => {
        const { account, info } = activeSession(state, request, expectedWorkspace);
        must(actorFor({ id: account.id, role: info.workspace.role, agency: true }), 'agency.setup', undefined, 'Only the principal can finish setup.');
        const agency = state.agencies.find(row => row.id === info.workspace.id);
        if (!agency) throw new HttpError(404, 'Team not found.');
        const value = typeof name === 'string' ? name.trim() : '';
        if (!value || value.length > 100) throw new HttpError(400, 'Enter a team name of 1 to 100 characters.');
        // The first branch is named after the agency until someone renames it.
        for (const branch of agency.branches ?? []) if (branch.name === agency.name) branch.name = value;
        agency.name = value;
        agency.setupPending = false;
        agency.setupCompletedAt ??= new Date().toISOString();
        account.lastWorkspaceId = agency.id;
      });
      return this.session(request);
    },
    async verifiedAccount(data) {
      const email = emailAddress(data.email);
      const name = typeof data.name === 'string' ? data.name.trim() : '';
      if (!email || !name || name.length > 100) throw new HttpError(400, 'Enter your name and a valid email address.');
      let salt, key;
      if (data.password !== undefined) {
        if (!validPassword(data.password)) throw new HttpError(400, 'Choose a password of 12 to 256 characters.');
        salt = randomBytes(16).toString('hex');
        key = await checkPassword(data.password, salt);
      }
      if (!key && !data.googleSubject) throw new HttpError(400, 'Verify your account before continuing.');
      if (data.googleSubject && (typeof data.googleSubject !== 'string' || data.googleSubject.length > 255)) throw new HttpError(400, 'Google did not verify your account.');
      let result;
      await store.update(state => {
        const emailAccount = state.accounts.find(row => row.email === email);
        let account = data.googleSubject ? state.accounts.find(row => row.googleSubject === data.googleSubject) ?? emailAccount : emailAccount;
        if (account && emailAccount && account.id !== emailAccount.id) throw new HttpError(403, 'This Google account cannot be linked automatically.');
        if (account?.revokedAt) throw new HttpError(403, 'This account is unavailable. Contact the team owner.');
        if (account && !data.googleSubject && independentlyVerified(account)) throw new HttpError(409, 'An account already exists. Sign in instead.');
        if (account && data.googleSubject && account.googleSubject && account.googleSubject !== data.googleSubject) {
          throw new HttpError(403, 'This Google account cannot be linked.');
        }
        if (!account) {
          account = { id: randomUUID(), workspaceId: randomUUID(), email, name, managedOnboarding: true,
            verifiedAt: new Date().toISOString(), ...(key ? { salt, passwordHash: key.toString('hex') } : {}) };
          state.accounts.push(account);
          if (!data.inviteToken) {
            const id = createAgency(state, account.id, { name: 'Your team' });
            state.agencies.find(row => row.id === id).setupPending = true;
            account.lastWorkspaceId = id;
          }
        }
        // Legacy invitations proved team membership, not ownership of a global identity.
        // Independent mailbox/Google proof replaces any password planted by that path.
        if (!independentlyVerified(account)) {
          delete account.passwordHash; delete account.salt;
          state.sessions = state.sessions.filter(row => row.accountId !== account.id);
          if (key) { account.salt = salt; account.passwordHash = key.toString('hex'); }
        }
        account.identityProof = data.googleSubject ? 'google' : 'mailbox';
        if (data.googleSubject) account.googleSubject = data.googleSubject;
        if (data.googleSubject) account.email = email;
        account.verifiedAt ??= new Date().toISOString();
        let selected = account.lastWorkspaceId ?? account.workspaceId;
        if (data.inviteToken) {
          const invite = findInvite(state, data.inviteToken);
          if (!invite?.workspaceId || invite.email !== account.email) throw new HttpError(400, 'Use the email address on this invitation.');
          selected = joinAgency(state, account, invite);
          state.invites = state.invites.filter(row => row !== invite);
          account.lastWorkspaceId = selected;
        }
        const available = accessibleWorkspaces(state, account).filter(row => !account.managedOnboarding || row.kind !== 'personal');
        if (!available.some(row => row.id === selected)) selected = available[0]?.id;
        result = startSession(state, account, Date.now(), selected ?? (account.agencyClosedAt ? '' : undefined));
      });
      return result;
    },
    canResetPassword(email) {
      const address = emailAddress(email);
      const account = address && store.snapshot().accounts.find(row => row.email === address && !row.revokedAt);
      return Boolean(account && independentlyVerified(account));
    },
    // Called only after the reset link proved control of the mailbox. Signs out every other device.
    async resetPassword(data) {
      const email = emailAddress(data.email);
      if (!validPassword(data.password)) throw new HttpError(400, 'Choose a password of 12 to 256 characters.');
      const salt = randomBytes(16).toString('hex');
      const key = await checkPassword(data.password, salt);
      let result;
      await store.update(state => {
        const account = state.accounts.find(row => row.email === email && !row.revokedAt);
        if (!account || !independentlyVerified(account)) throw new HttpError(400, 'This reset link is invalid or expired.');
        account.salt = salt;
        account.passwordHash = key.toString('hex');
        state.sessions = state.sessions.filter(row => row.accountId !== account.id);
        const available = accessibleWorkspaces(state, account).filter(row => !account.managedOnboarding || row.kind !== 'personal');
        const preferred = account.lastWorkspaceId ?? account.workspaceId;
        const selected = available.some(row => row.id === preferred) ? preferred : available[0]?.id;
        if (!selected && !account.agencyClosedAt) throw new HttpError(409, 'Your password changed, but you are not in a team yet. Ask your team owner for an invitation.');
        result = startSession(state, account, Date.now(), selected ?? '');
      });
      attempts.delete(email);
      return result;
    },
    async startVerifiedSession(accountId) {
      let result;
      await store.update(state => {
        const account = state.accounts.find(row => row.id === accountId && !row.revokedAt);
        if (!account || (account.managedOnboarding && !independentlyVerified(account))) throw new HttpError(401, 'Sign in again to continue.');
        const available = accessibleWorkspaces(state, account).filter(row => !account.managedOnboarding || row.kind !== 'personal');
        const preferred = account.lastWorkspaceId ?? account.workspaceId;
        const selected = available.some(row => row.id === preferred) ? preferred : available[0]?.id;
        if (!selected && !account.agencyClosedAt) throw new HttpError(401, 'Sign in again to continue.');
        result = startSession(state, account, Date.now(), selected ?? '');
      });
      return result;
    },
    async bootstrap(data) {
      const email = emailAddress(data.email);
      const name = typeof data.name === 'string' ? data.name.trim() : '';
      if (!email || !name || name.length > 100) throw new HttpError(400,'Enter your name and a valid work email.');
      if (!validPassword(data.password)) throw new HttpError(400,'Choose a password of at least 12 characters.');
      const salt = randomBytes(16).toString('hex');
      const key = await checkPassword(data.password,salt);
      let result;
      await store.update(state => {
        if (state.accounts.length) throw new HttpError(409,'This workspace already has an owner. Sign in instead.');
        const account = {id:randomUUID(),workspaceId:randomUUID(),email,name,salt,passwordHash:key.toString('hex'),identityProof:'operator'};
        state.accounts.push(account);
        const workspaceId = createAgency(state,account.id,{name:data.agencyName});
        account.lastWorkspaceId = workspaceId;
        if (onboardingEnabled) {
          account.managedOnboarding = true;
          state.agencies.find(row => row.id === workspaceId).setupPending = true;
        }
        result = startSession(state,account,Date.now(),workspaceId);
      });
      return result;
    },
    async invite(data) {
      const email = emailAddress(data.email);
      if (!email) throw new HttpError(400, 'Enter a valid email address.');
      const value = token();
      const now = Date.now();
      const expiresAt = now + inviteLifetime;
      await store.update(state => {
        if (state.accounts.some(account => account.email === email)) throw new HttpError(409, 'An account already exists for this email.');
        state.invites = state.invites.filter(row => row.expiresAt > now && (row.email !== email || row.workspaceId));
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
        if (state.accounts.some(row => row.email === invite.email)) throw new HttpError(409, 'Sign in with the email address on this invite.');
        const account = { id: randomUUID(), workspaceId: randomUUID(), email: invite.email, name, salt, passwordHash: key.toString('hex') };
        if (onboardingEnabled) account.managedOnboarding = true;
        state.invites = state.invites.filter(row => row !== invite);
        state.accounts.push(account);
        let workspaceId;
        if (invite.workspaceId) {
          if (state.agencies.find(row => row.id === invite.workspaceId)?.setupPending) throw new HttpError(409, 'This team is not ready to accept members.');
          workspaceId = joinAgency(state, account, invite);
        } else if (onboardingEnabled) {
          throw new HttpError(403, 'Verify your email before setting up a new team.');
        } else workspaceId = account.workspaceId;
        if (onboardingEnabled && invite.shared) throw new HttpError(403, 'This invite link was shared directly, so verify your email to join.');
        // The invite was emailed to this address; following its link proves the inbox, like a verification link.
        if (onboardingEnabled) account.identityProof = 'mailbox';
        account.verifiedAt = new Date().toISOString();
        account.lastWorkspaceId = workspaceId;
        result = startSession(state, account, Date.now(), workspaceId);
      });
      return result;
    },
    async signIn(data) {
      const email = emailAddress(data.email);
      const invalid = () => new HttpError(401, 'Email or password is incorrect.');
      if (!email || !validPassword(data.password)) throw invalid();
      countAttempt(email);
      const account = store.snapshot().accounts.find(row => row.email === email && !row.revokedAt);
      const expected = account?.passwordHash ? Buffer.from(account.passwordHash, 'hex') : dummyDigest;
      const supplied = await checkPassword(data.password, account?.salt ?? dummySalt);
      if (!timingSafeEqual(supplied, expected) || !account || (onboardingEnabled && !independentlyVerified(account))) throw invalid();
      let result;
      await store.update(state => {
        const current = state.accounts.find(row => row.id === account.id && !row.revokedAt);
        if (!current || (onboardingEnabled && !independentlyVerified(current)) || current.passwordHash !== account.passwordHash || current.salt !== account.salt) throw invalid();
        const invite = data.token ? findInvite(state, data.token) : null;
        if (data.token && (!invite?.workspaceId || invite.email !== current.email)) {
          throw new HttpError(400, 'This invite is invalid or belongs to another email address.');
        }
        const available = accessibleWorkspaces(state, current).filter(row => !current.managedOnboarding || row.kind !== 'personal');
        const preferred = current.lastWorkspaceId ?? current.workspaceId;
        const workspaceId = invite ? joinAgency(state, current, invite) :
          available.some(row => row.id === preferred) ? preferred : available[0]?.id;
        if (!workspaceId && !current.agencyClosedAt) throw new HttpError(403, 'Your account isn’t part of a team right now. Ask your team owner to invite you again.');
        if (invite) state.invites = state.invites.filter(row => row !== invite);
        if (workspaceId) current.lastWorkspaceId = workspaceId;
        result = startSession(state, current, Date.now(), workspaceId ?? '');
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
