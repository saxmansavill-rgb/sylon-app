import { HttpError } from './listing-details.mjs';
import { accountEmail } from './account-email.mjs';

export function publicDownload(value) {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.hash ||
        ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) return null;
    return url.href;
  } catch { return null; }
}

export function createOnboardingMailer({ env = process.env, transport, fetchResponse = fetch } = {}) {
  const smtpUser = env.SYLON_SMTP_USER?.trim() || 'sylonsystems@gmail.com';
  const smtpPassword = env.SYLON_SMTP_PASSWORD?.trim();
  const resend = env.SYLON_RESEND_API_KEY?.trim();
  const gmail = env.SYLON_GMAIL_CLIENT_ID && env.SYLON_GMAIL_CLIENT_SECRET && env.SYLON_GMAIL_REFRESH_TOKEN;
  const from = gmail ? `Sylon Systems <${smtpUser}>` : env.SYLON_MAIL_FROM?.trim() || `Sylon Systems <${smtpUser}>`;
  const configured = Boolean(transport || gmail || smtpPassword || resend);
  let smtp;
  let access;
  async function googleJson(url, options) {
    let response;
    try { response = await fetchResponse(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(15_000) }); }
    catch { throw new HttpError(503, 'The invitation sender could not be reached. Check its Gmail connection.'); }
    if (!response.ok) throw new HttpError(503, 'The invitation sender needs to reconnect its Gmail account.');
    let text;
    try { text = await response.text(); if (Buffer.byteLength(text) > 65_536) throw new Error(); return JSON.parse(text); }
    catch { throw new HttpError(503, 'The invitation sender returned an unreadable response.'); }
  }
  return {
    status: () => ({ configured, sender: configured ? from : null, provider: gmail ? 'Gmail API' : smtpPassword ? 'Gmail SMTP' : resend ? 'Resend' : transport ? 'Test transport' : null }),
    async send({ to, subject, text, html, attachments, id }) {
      if (!configured) throw new HttpError(503, 'Email is not connected on this Sylon server yet. Ask its owner to configure the invitation sender.');
      if (!accountEmail(to) || /[\r\n]/.test(subject + to + from)) throw new HttpError(400, 'Enter a valid recipient.');
      if (!/^[A-Za-z0-9_-]{1,120}$/.test(id)) throw new HttpError(400, 'Invalid email request.');
      if (transport) {
        try { return await transport({ from, to, subject, text, html, attachments, id }); }
        catch { throw new HttpError(503, 'Email delivery could not be confirmed. Check the invitation before resending.'); }
      }
      if (gmail) {
        if (!access || access.until < Date.now() + 30_000) {
          const token = await googleJson('https://oauth2.googleapis.com/token', {
            method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ client_id: env.SYLON_GMAIL_CLIENT_ID, client_secret: env.SYLON_GMAIL_CLIENT_SECRET,
              refresh_token: env.SYLON_GMAIL_REFRESH_TOKEN, grant_type: 'refresh_token' }).toString()
          });
          if (typeof token.access_token !== 'string' || token.access_token.length > 4096 || !Number.isFinite(token.expires_in) ||
              !(token.scope ?? '').split(' ').includes('https://www.googleapis.com/auth/gmail.send')) {
            throw new HttpError(503, 'The invitation sender needs the Gmail send permission. Reconnect it using the documented sender setup.');
          }
          access = { value: token.access_token, until: Date.now() + Math.min(token.expires_in, 3600) * 1000 };
        }
        const headers = { Authorization: 'Bearer ' + access.value };
        const identity = await googleJson('https://openidconnect.googleapis.com/v1/userinfo', { headers });
        if (identity.email_verified !== true || identity.email?.toLowerCase() !== smtpUser.toLowerCase()) {
          access = undefined;
          throw new HttpError(503, 'The connected Gmail account does not match Sylon’s configured invitation sender.');
        }
        const { default: MailComposer } = await import('nodemailer/lib/mail-composer/index.js');
        const raw = await new MailComposer({ from:'Sylon Systems <'+smtpUser+'>', to, subject, text, html, attachments,
          messageId:'<'+id+'@sylon.systems>', date:new Date(), disableFileAccess:true, disableUrlAccess:true }).compile().build();
        const result = await googleJson('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
          method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
          body: JSON.stringify({ raw: Buffer.from(raw).toString('base64url') })
        });
        if (typeof result.id !== 'string') throw new HttpError(503, 'Email delivery could not be confirmed.');
        return { id: result.id, accepted: true };
      }
      if (resend) {
        let response;
        try {
          response = await fetchResponse('https://api.resend.com/emails', {
            method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15_000),
            headers: { Authorization: 'Bearer ' + resend, 'Content-Type': 'application/json', 'Idempotency-Key': id },
            body: JSON.stringify({ from, to: [to], subject, text, html, ...(attachments?.length ? {attachments:attachments.map(item=>({filename:item.filename,content:Buffer.from(item.content).toString('base64'),content_id:item.cid}))} : {}) })
          });
        } catch { throw new HttpError(503, 'Email delivery could not be confirmed. Check the invitation before resending.'); }
        if (!response.ok) throw new HttpError(503, 'The email provider could not accept this invitation. Check the sender connection.');
        let result;
        try { result = await response.json(); } catch {}
        if (typeof result?.id !== 'string') throw new HttpError(503, 'Email delivery could not be confirmed.');
        return { id: result.id, accepted: true };
      }
      if (!smtp) {
        const { default: nodemailer } = await import('nodemailer');
        smtp = nodemailer.createTransport({
          host: 'smtp.gmail.com', port: 465, secure: true,
          auth: { user: smtpUser, pass: smtpPassword },
          tls: { rejectUnauthorized: true }, logger: false, debug: false,
          connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 15_000
        });
      }
      try {
        const result = await smtp.sendMail({ from, to, subject, text, html, attachments, disableFileAccess:true, disableUrlAccess:true, messageId: `<${id}@sylon.systems>` });
        if (!result.accepted?.includes(to)) throw new Error();
        return { id: result.messageId, accepted: true };
      } catch { throw new HttpError(503, 'Email delivery could not be confirmed. Check the invitation before resending.'); }
    }
  };
}
