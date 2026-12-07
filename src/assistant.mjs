// A provider takes the question and a read-only workspace snapshot and returns an answer and optional draft metadata.
export const demoProvider = {
  async answer({ question, workspace }) {
    const { listings, conversations } = workspace;
    const query = question.toLowerCase();
    const namedContact = conversations.find(({ contact }) => query.includes(contact.toLowerCase()));
    const listing = listings.find(({ title }) => query.includes(title.toLowerCase()));

    if (/\b(draft|reply|respond)\b/.test(query)) {
      const contact = namedContact ?? (!listing && /\blatest\b/.test(query) ? conversations[0] : null);
      if (!contact) {
        return { answer: 'Include the full contact name to draft a reply, or ask me to draft a reply for the latest conversation.' };
      }
      const property = listings.find(({ id }) => id === contact.listingId);
      // The recorded next step is a note for the agent, so it sits above the
      // message rather than inside text that may be copied to the client.
      const answer = [
        'Draft for ' + contact.contact + (contact.nextAction ? '\nNext step on record: ' + contact.nextAction : ''),
        'Hi ' + contact.contact.split(' ')[0] + ', thanks for getting in touch' +
          (property ? ' about ' + property.title : '') +
          '. I’ll check the details and get back to you with an update. Is there anything else you’d like me to confirm?'
      ].join('\n\n');
      return { answer, draft: { source: 'assistant', recordId: contact.id, contact: contact.contact, demo: contact.id.startsWith('demo-') } };
    }

    return { answer: workspaceAnswer({ query, namedContact, listing, listings, conversations }) };
  }
};

function workspaceAnswer({ query, namedContact, listing, listings, conversations }) {

  if (namedContact) {
    const property = listings.find(({ id }) => id === namedContact.listingId);
    return [
      namedContact.contact + ' · ' + namedContact.channel + (property ? ' · ' + property.title : ''),
      namedContact.notes,
      namedContact.nextAction ? 'Next step: ' + namedContact.nextAction : '',
      namedContact.followUp ? 'Follow up on ' + namedContact.followUp + '.' : ''
    ].filter(Boolean).join('\n\n');
  }

  if (/follow[ -]?up|next step|viewing/.test(query)) {
    const due = conversations.filter(({ followUp }) => followUp).sort((a, b) => a.followUp.localeCompare(b.followUp));
    return due.length
      ? ['Scheduled follow-ups', ...due.slice(0, 6).map(row => '• ' + row.followUp + ' · ' + row.contact + ' · ' + (row.nextAction || 'Check in'))].join('\n')
      : 'There are no dated follow-ups. Add a date to a conversation to put it on your list.';
  }

  if (listing) {
    return listing.title + ' · ' + listing.status + '\n' + listing.area +
      '\n' + conversations.filter(({ listingId }) => listingId === listing.id).length + ' linked conversations.';
  }

  if (/\b(listings?|properties|active|offers?)\b/.test(query)) {
    const relevant = /\bactive\b/.test(query) ? listings.filter(({ status }) => status === 'Active') : listings;
    return relevant.length
      ? relevant.slice(0, 8).map(row => '• ' + row.title + ' · ' + row.area + ' · ' + row.status).join('\n')
      : 'There are no matching listings in your workspace.';
  }

  if (/\b(conversations?|contacts?|enquir(?:y|ies)|inbox)\b/.test(query)) {
    return conversations.length
      ? conversations.slice(0, 6).map(row => '• ' + row.contact + ' · ' + row.channel + '\n  ' + row.notes).join('\n\n')
      : 'Your conversation log is empty.';
  }

  if (/\b(summary|summarize|summarise|workspace|overview|briefing)\b/.test(query)) {
    return 'Your workspace\n\n' + listings.length + ' listings (' +
      listings.filter(({ status }) => status === 'Active').length + ' active), ' +
      conversations.length + ' logged conversations, and ' +
      conversations.filter(({ followUp }) => followUp).length + ' dated follow-ups.';
  }

  return 'In this demo I can summarize your workspace, show listings or follow-ups, and pull up notes or draft a reply for a contact you name.';
}
