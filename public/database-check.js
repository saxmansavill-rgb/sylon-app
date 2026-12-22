// Checks what an owner pasted on the database step, in the browser, before anything is sent. Each problem is one
// sentence saying what to do next and never repeats the pasted text. The server checks the same things again.
// Spaces and quotation marks around a pasted URI are removed here and by the server, not reported.
export const cleanDatabaseText = uri => uri.replace(/^[\s"'“‘]+|[\s"'”’]+$/g, '');
export function databaseTextProblem(uri, password = '') {
  const text = cleanDatabaseText(uri);
  if (!text) return '';
  if (/^psql\b/i.test(text)) return 'That is a psql command, so copy the URI that starts with postgresql:// instead.';
  if (/^(export\s+)?[A-Z_]*DATABASE_URL\s*=/i.test(text)) return 'Delete DATABASE_URL= so the box starts with postgresql://.';
  if (!/^postgres(ql)?:\/\//i.test(text)) return 'Copy the URI that starts with postgresql:// and paste it here.';
  let url;
  try { url = new URL(text); } catch { return 'Copy the URI again from Supabase and type your password in the password box, not in the URI.'; }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.hostname.endsWith('.supabase.co')) return 'That is the Direct connection, so change Method to Session pooler in Supabase and copy the URI again.';
  if (url.port === '6543') return 'That is the Transaction pooler, so choose Session pooler (port 5432) in Supabase and copy the URI again.';
  if (!local && !url.hostname.endsWith('.pooler.supabase.com')) return 'Copy the URI from Supabase Connect with Method set to Session pooler.';
  let inside;
  try { inside = decodeURIComponent(url.password); } catch { return 'Copy the URI again from Supabase and type your password in the password box, not in the URI.'; }
  if (!password && (!inside || /\[.*password.*\]|YOUR.PASSWORD/i.test(inside))) return 'Type your database password in the Database password box.';
  return '';
}
