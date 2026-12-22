// What went wrong with an account or invitation email, and what to tell whoever pressed the button.
import { HttpError } from './listing-details.mjs';

// The inviter is told about the other person's inbox; someone signing up is told about their own.
const messages = {
  // It may or may not have gone.
  unconfirmed: {
    invitation: 'Sylon could not confirm that the invitation email was sent. Ask them to check their inbox and spam folder. If it is not there, use Show invite link, or Resend email.',
    own: 'Sylon could not confirm that the email was sent. Check your inbox and spam folder. If it is not there, choose Resend verification email.'
  },
  // Every kind below means it did not go.
  limit: {
    invitation: 'Not sent: the daily sending limit for email has been reached. It resets within a day. You can use Show invite link and send the link yourself, but someone new to Sylon also needs a verification email, so they may have to wait.',
    own: 'Not sent: Sylon has reached its daily sending limit for email. It resets within a day, so try again tomorrow.'
  },
  busy: {
    invitation: 'Not sent: Gmail is limiting how fast Sylon can send. Wait a few minutes, then use Resend email.',
    own: 'Not sent: Sylon is sending a lot of email right now. Wait a few minutes, then try again.'
  },
  reconnect: {
    invitation: 'Not sent: the invitation sender needs to reconnect its Gmail account. You can use Show invite link and send the link yourself, but someone new to Sylon also needs a verification email, so they may have to wait.',
    own: 'Not sent: Sylon cannot send email at the moment. Try again later.'
  },
  unavailable: {
    invitation: 'Not sent: the email service did not accept it. Try Resend email in a few minutes, or use Show invite link and send the link yourself.',
    own: 'Not sent: the email service did not accept it. Try again in a few minutes.'
  }
};

export const notSent = kind => kind !== undefined && kind !== 'unconfirmed';

export function mailProblem(kind, audience = 'invitation', status = 503) {
  return Object.assign(new HttpError(status, messages[kind][audience]), { mail: kind });
}

// Google's answers: the token endpoint sends { error: 'invalid_grant' }, Gmail sends
// { error: { message, errors: [{ reason }] } }. The daily sending limit is a 429 that says "(Mail sending)".
export function googleProblem(step, status, body) {
  const message = typeof body?.error?.message === 'string' ? body.error.message : '';
  const reasons = Array.isArray(body?.error?.errors) ? body.error.errors.map(row => row?.reason) : [];
  if (/\(Mail sending\)/i.test(message) || reasons.includes('dailyLimitExceeded')) return 'limit';
  if (status === 429 || reasons.includes('rateLimitExceeded') || reasons.includes('userRateLimitExceeded')) return 'busy';
  if (status === 401 || reasons.includes('insufficientPermissions') || ['invalid_grant', 'invalid_client', 'unauthorized_client'].includes(body?.error)) return 'reconnect';
  // A server error while sending leaves it unknown whether Google took the message.
  return step === 'send' && status >= 500 ? 'unconfirmed' : 'unavailable';
}
