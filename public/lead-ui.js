import { setupRecordSheet } from './record-sheet.js';
import { sourceWorkLinks } from './work-ui.js';
import { button, choices, feedback, node, pager, reachActions, relatedLink, showing, values } from './crm.js';
import { contactPicker } from './contact-picker.js';
import { withMessage } from './message-ui.js';
import { readEnquiry } from './paste-enquiry.js';

const byId = id => document.getElementById(id);
const types = ['Buyer', 'Seller', 'Tenant', 'Landlord', 'Other'];
const sources = ['Property24', 'Private Property', 'Website', 'Show day', 'Walk-in', 'Phone', 'WhatsApp', 'Referral', 'Other'];
const sourceKey = 'sylon-enquiry-source';
const kinds = [['enquiry', 'Enquiry'], ['property_saved', 'Property saved'], ['property_viewed', 'Property viewed']];
const modes = [['queue', 'Manager review queue'], ['agent', 'Specific agent'], ['rotation', 'Round robin team'], ['pool', 'First to claim']];
const dates = new Intl.DateTimeFormat('en-ZA', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Johannesburg' });

function field(label, control, className = 'field') {
  const wrapper = node('label', '', className);
  wrapper.append(control, node('span', label));
  if (className === 'field') wrapper.prepend(wrapper.lastElementChild);
  return wrapper;
}

function input(type, value = '') {
  const element = node('input');
  element.type = type;
  if (type === 'checkbox') element.checked = value;
  else element.value = value ?? '';
  return element;
}

function select(options, selected) {
  const element = node('select');
  choices(element, options, selected);
  return element;
}

function named(items) {
  return items.map(({ id, name }) => [id, name]);
}

function status(lead, members) {
  if (lead.deletedAt) return 'Deleted';
  if (lead.status === 'worked') return 'Worked';
  if (lead.pool) return 'Available to claim';
  if (lead.ownerId) return members.find(row => row.id === lead.ownerId)?.name ?? 'Assigned';
  return members.length > 1 ? 'Manager review' : 'To follow up'; // nobody reviews the leads of someone working alone
}

export function setupLeads({ api, filters, getWorkspace, onChanged, startWork, openAppointment, refreshRecommendations, live }) {
  const createDialog = byId('lead-create');
  const createForm = byId('lead-create-form');
  const forwardDialog = byId('lead-forward-dialog');
  const forwardForm = byId('lead-forward-form');
  const detail = byId('lead-detail');
  const sourceForm = byId('routing-source-form');
  const previewForm = byId('routing-preview');
  const availableForm = byId('routing-availability-form');
  const sourceSelect = byId('routing-source');
  const ruleList = byId('routing-rules');
  const leadFilter = byId('lead-filter');
  const agentFilter = byId('lead-agent');
  // Remembered filters (F7): restored once, before the first list; a link from elsewhere (overview) shows its own view.
  let restored = false;
  let linked = false;
  let session;
  let settings;
  let readFallback;
  let currentPage;
  let listRequest = 0;
  let settingsRequest = 0;
  let pending = false;
  let attempt;
  const enquiry = setupRecordSheet({ dialog: detail, route: '#leads', label: 'Enquiry', canClose: () => !pending });
  // What this member may do (F6); each enquiry also says what may be done with it.
  const may = action => SylonUI.can(session, action);
  const people = () => [['', 'No contact selected']];
  const listings = () => [['', 'No listing selected'], ...(getWorkspace()?.listings ?? []).map(row => [row.id, row.title])];

  function openQueue(filter = '') {
    leadFilter.value = filter;
    agentFilter.value = '';
    linked = true;
    if (location.hash !== '#leads') location.hash = '#leads';
    else loadQueue();
  }

  function answerRow(lead, members) {
    const item = node('li');
    const link = relatedLink('', 'leads', lead.id);
    link.className = 'record';
    const main = node('span', '', 'record-main');
    main.append(node('strong', lead.name || 'Enquiry needs review', 'record-title'),
      node('span', [lead.source, members.length > 1 ? status(lead, members) : ''].filter(Boolean).join(' · '), 'record-detail'));
    const side = node('span', '', 'record-side');
    if (lead.escalatedAt) side.append(node('span', 'Overdue', 'record-status urgency overdue'));
    side.append(node('span', 'Reply by ' + dates.format(new Date(lead.responseDueAt)), 'record-meta'));
    link.append(main, side);
    item.append(link);
    return item;
  }

  function showAlerts({ answer, members }) {
    const panel = byId('lead-overview-alert');
    const { total, leads, teamOverdue } = answer;
    const list = byId('answer-records');
    // Keep a focused row focusable during a background refresh.
    if (!list.contains(document.activeElement)) list.replaceChildren(...leads.map(row => answerRow(row, members)));
    byId('answer-all').textContent = total > leads.length ? 'View all ' + total : 'View all';
    byId('answer-team').hidden = !teamOverdue;
    byId('answer-team').querySelector('a').textContent = teamOverdue + (teamOverdue === 1 ? ' more lead is overdue in your team' : ' more leads are overdue in your team');
    panel.hidden = !total && !teamOverdue;
  }

  const leadPages = pager(byId('lead-records'), 100, () => loadQueue());
  async function restore() {
    if (restored || !filters) return;
    await filters.load();
    restored = true;
    const saved = filters.get('leads');
    if (!linked) leadFilter.value = saved.filter && !leadFilter.querySelector('[value="' + saved.filter + '"]')?.hidden ? saved.filter : '';
    filters.fill(agentFilter, linked ? '' : saved.agent);
  }
  const rememberFilters = () => filters?.save('leads', { filter: leadFilter.value, agent: agentFilter.value });

  async function loadQueue({ quiet = false } = {}) {
    const sequence = ++listRequest;
    await restore();
    const selected = currentPage === 'leads' ? leadFilter.value : '';
    const agent = currentPage === 'leads' ? agentFilter.value : '';
    const summary = byId('lead-summary');
    if (!quiet && currentPage === 'leads' && !byId('lead-records').children.length) summary.textContent = 'Loading enquiries…';
    try {
      const result = await api('leads?' + new URLSearchParams({ filter: selected, limit: leadPages.limit(selected), ...(agent ? { agent } : {}) }));
      if (sequence !== listRequest) return;
      showAlerts(result);
      leadFilter.querySelector('[value=review]').hidden = !may('lead.route') || !(result.members?.length > 1);
      if (currentPage !== 'leads') return;
      const forAgent = agent ? ' for ' + filters.name(agent) : '';
      // Nothing at all yet reads differently from a filter that matches nothing.
      const first = !result.total && !result.any && !selected && !agent;
      byId('lead-first').hidden = !first;
      summary.textContent = result.total ? result.total + (result.total === 1 ? ' enquiry' : ' enquiries') + forAgent +
        showing(result.total, result.leads.length) : first ? 'No enquiries yet.' + (may('lead.edit') ? ' Add the first one here.' : '') :
          'No enquiries match this view' + forAgent + '.';
      leadPages.update(result.leads.length, result.total);
      byId('lead-records').replaceChildren(...result.leads.map(lead => {
        const item = node('li');
        const link = relatedLink('', 'leads', lead.id);
        link.className = 'record';
        const title = node('span', '', 'record-main');
        title.append(node('strong', lead.name || 'Enquiry needs review', 'record-title'));
        const kind = kinds.find(([key]) => key === lead.kind)?.[1];
        title.append(node('span', [lead.source, kind, lead.territory].filter(Boolean).join(' · '), 'record-detail'));
        const label = status(lead, result.members);
        const late = !lead.deletedAt && lead.escalatedAt && !lead.firstResponseAt && lead.status === 'open';
        link.append(title, node('span', late ? 'Overdue · ' + label : label, late ? 'record-status urgency overdue' : 'record-status'));
        item.append(link);
        return item;
      }));
      return true;
    } catch (error) {
      if (sequence === listRequest && !quiet) summary.textContent = error.message;
    }
  }

  function disclosure(label, body) {
    const section = node('details', '', 'workspace-disclosure lead-disclosure');
    section.append(node('summary', label), body);
    return section;
  }

  function facts(values) {
    const list = node('dl', '', 'detail-fields');
    for (const [label, value] of values) {
      if (!value) continue;
      const row = node('div');
      row.append(node('dt', label), node('dd', value));
      list.append(row);
    }
    return list;
  }

  function actionControls(lead, members) {
    const form = node('div', '', 'crm-form lead-routing-controls');
    if (!(lead.canAssign || lead.canRoute) || lead.status !== 'open' || lead.deletedAt) return form;
    const add = (label, options, action, key, fieldName, selected = '') => {
      const picker = select(options, selected);
      const row = node('div', '', 'lead-routing-row');
      row.append(field(label, picker), button(action, () => updateLead(lead.id, { action: key, [fieldName]: picker.value })));
      form.append(row);
      return picker;
    };
    // Only people this member may hand the enquiry to (F6): their team, their branch or everyone.
    if (lead.canAssign && members.length > 1) add('Assign to', [['', 'Manager review queue'], ...named(members.filter(row => row.assignable !== false))], 'Save assignment', 'assign', 'ownerId', lead.ownerId);
    if (!lead.canRoute) return form;
    if (!lead.contactId) contactPicker(add('Resolve contact', people(), 'Link contact', 'link-contact', 'contactId'), api);
    if (!lead.listingId && lead.listingReference && !lead.ownerId && !lead.pool) {
      add('Resolve listing', listings(), 'Link listing', 'link-listing', 'listingId');
    }
    if (!lead.ownerId && !lead.pool && !lead.reviewReason) {
      form.append(button('Run routing again', () => updateLead(lead.id, { action: 'route-again' })));
    }
    return form;
  }

  function renderLead({ lead, members, teams, reach, ...work }) {
    const contactName = lead.name || 'Enquiry needs review';
    byId('lead-detail-title').textContent = contactName;
    const content = node('div', '', 'lead-detail');
    const open = lead.status === 'open' && !lead.deletedAt;
    const due = !open ? '' : lead.firstResponseAt ? 'Contacted ' + dates.format(new Date(lead.firstResponseAt)) : 'Response due ' + dates.format(new Date(lead.responseDueAt));
    content.append(node('p', [status(lead, members), lead.source, due].filter(Boolean).join(' · '), 'lead-summary-line'));
    if (lead.reviewReason && open) content.append(node('p', lead.reviewReason, 'notice'));
    if (lead.message) {
      const enquiry = node('section', '', 'lead-message');
      enquiry.append(node('h3', 'Enquiry'), node('p', lead.message));
      content.append(enquiry);
    }
    const contact = facts([['Phone', lead.phone], ['Email', lead.email]]);
    if (contact.children.length) content.append(contact);
    content.append(...withMessage(reachActions(reach), reach, { kind: 'lead', id: lead.id, after: async () => {
      await refreshLeadViews();
      const current = await api('leads/' + lead.id);
      if (enquiry.isShowing(lead.id)) renderLead(current);
    } }));

    const actions = node('div', '', 'crm-actions lead-primary-actions');
    const assigned = Boolean(lead.canWork);
    const poolTeam = teams.find(row => row.id === lead.pool?.teamId);
    const canClaim = poolTeam?.memberIds.includes(session?.account?.id);
    if (open && (canClaim || assigned)) {
      const primary = button(canClaim ? 'Claim lead' : 'Mark worked',
        () => updateLead(lead.id, { action: canClaim ? 'claim' : 'worked' }));
      primary.classList.replace('secondary', 'primary');
      actions.append(primary);
    }
    if (lead.contactId) {
      const link = relatedLink('Open contact', 'people', lead.contactId);
      link.className = 'sylon-btn button secondary';
      actions.append(link);
    }
    if (actions.children.length) content.append(actions);

    const details = node('div');
    details.append(facts([
      ['Event', kinds.find(([key]) => key === lead.kind)?.[1]], ['Enquiry type', lead.type],
      ['Received', dates.format(new Date(lead.receivedAt))], ['Routing reason', lead.routingReason],
      ['Last email reply', lead.lastEmailReplyAt && dates.format(new Date(lead.lastEmailReplyAt))],
      ['Claim by', lead.pool && dates.format(new Date(lead.pool.claimUntil))],
      ['Consent', lead.consent.tracking ? 'Consented property activity' : lead.consent.contactAboutEnquiry ? 'Contact about this enquiry' : 'No permission recorded'],
      ['Listing', (getWorkspace()?.listings ?? []).find(row => row.id === lead.listingId)?.title],
      ['Listing match', lead.listingMatch],
      ['Campaign', [lead.campaign.source, lead.campaign.medium, lead.campaign.campaign].filter(Boolean).join(' · ')]
    ]), actionControls(lead, members));
    if (open && lead.ownerId && assigned) {
      details.append(button('Release lead', () => updateLead(lead.id, { action: 'release' })));
    }
    content.append(disclosure('Details and routing', details));

    if (!lead.deletedAt) {
      const linked = node('div', '', 'lead-related');
      const links = node('div', '', 'secondary-links');
      if (lead.listingId) links.append(relatedLink('Open listing', 'listings', lead.listingId));
      if (lead.inboxThreadId) links.append(relatedLink('Open inbox conversation', 'inbox', lead.inboxThreadId));
      if (lead.canLogEmailReply) links.append(button('Record email reply', () => updateLead(lead.id, { action: 'log-email-reply' })));
      links.append(...sourceWorkLinks(work));
      if (links.children.length) linked.append(links);
      const tools = node('div', '', 'crm-actions');
      const refs = { leadId: lead.id, contactId: lead.contactId, listingId: lead.listingId, threadId: lead.inboxThreadId || '' };
      if (may('task.edit')) tools.append(button('Add follow-up', () => { enquiry.close({ restore: false }); startWork('tasks', refs); }));
      if (may('appointment.edit')) tools.append(button('Book viewing', () => { enquiry.close({ restore: false }); openAppointment({ ...refs, title: ('Viewing · ' + contactName).slice(0, 120) }); }));
      if (open) tools.append(button('Prioritise lead', async event => {
        try {
          await api('recommendations/' + lead.id, { method: 'POST', data: { action: 'prioritise' } });
          event.target.textContent = 'Prioritised';
          await refreshRecommendations();
        } catch (error) { feedback('lead-detail-feedback', error.message); }
      }));
      const dealTitle = [(getWorkspace()?.listings ?? []).find(row => row.id === lead.listingId)?.title, contactName].filter(Boolean).join(' · ').slice(0, 120);
      if (may('deal.edit') && (lead.contactId || lead.listingId)) tools.append(button('New deal', () => { enquiry.close({ restore: false }); startWork('deals', { ...refs, title: dealTitle }); }));
      linked.append(tools);
      content.append(disclosure('Related work', linked));
    }

    const timeline = node('ol', '', 'lead-timeline');
    for (const event of [...lead.history].reverse()) timeline.append(node('li', dates.format(new Date(event.at)) + ' · ' + event.reason));
    if (timeline.children.length) content.append(disclosure('History', timeline));
    if (lead.canRemove) {
      const remove = button(lead.deletedAt ? 'Restore lead' : 'Delete lead', event => changeDeletion(lead, event.currentTarget));
      remove.classList.add('lead-delete');
      content.append(remove);
    }
    byId('lead-detail-content').replaceChildren(content);
    feedback('lead-detail-feedback');
  }

  async function changeDeletion(lead, trigger) {
    const deleting = !lead.deletedAt;
    if (pending || (deleting && !confirm('Move this lead to Deleted?'))) return;
    const done = SylonUI.beginButton(trigger);
    if (!done) return;
    const path = 'leads/' + lead.id;
    pending = true;
    try {
      const { lead: updated } = await api(path, {
        method: 'POST', data: deleting ? { action: 'delete' } : { action: 'restore', deletedAt: lead.deletedAt }
      });
      if (enquiry.isShowing(lead.id)) enquiry.close();
      if (deleting) {
        SylonUI.toast('Lead moved to Deleted.', { action: { label: 'Undo', async onClick() {
          try {
            await api(path, { method: 'POST', data: { action: 'restore', deletedAt: updated.deletedAt } });
            await refreshLeadViews();
            SylonUI.toast('Lead restored.');
          } catch (error) { SylonUI.toast(error.message); }
        } } });
      } else SylonUI.toast('Lead restored.');
      await refreshLeadViews();
    } catch (error) {
      if (enquiry.isShowing(lead.id)) feedback('lead-detail-feedback', error.message);
    } finally {
      pending = false;
      done();
    }
  }

  async function refreshLeadViews() {
    await Promise.all([loadQueue(), refreshRecommendations(), onChanged()]);
  }

  async function updateLead(id, data) {
    if (pending) return;
    pending = true;
    try {
      await api('leads/' + id, { method: 'POST', data });
      await refreshLeadViews();
      const current = await api('leads/' + id);
      if (enquiry.isShowing(id)) renderLead(current);
    } catch (error) {
      if (enquiry.isShowing(id)) feedback('lead-detail-feedback', error.message);
    }
    finally { pending = false; }
  }

  // Where the last one came from, so a show day or a run of portal enquiries takes one tap once.
  let source = '';
  const sourceTaps = sources.map(label => {
    const control = button(label, () => chooseSource(source === label ? '' : label));
    byId('lead-sources').append(control);
    return control;
  });
  function chooseSource(next) {
    source = sources.includes(next) ? next : '';
    sourceTaps.forEach((control, index) => control.setAttribute('aria-pressed', String(sources[index] === source)));
  }
  const remembered = () => { try { return localStorage.getItem(sourceKey) ?? ''; } catch { return ''; } };
  const remember = () => { try { localStorage.setItem(sourceKey, source); } catch {} };

  // People already saved with this number or address. The server names only contacts this person may see.
  let lookup = 0;
  let lookupTimer;
  function checkDuplicates() {
    clearTimeout(lookupTimer);
    const box = byId('lead-duplicates');
    const request = ++lookup;
    const { contactId, phone, email } = createForm.elements;
    if (contactId.value || (!phone.value.trim() && !email.value.trim())) { box.hidden = true; return; }
    lookupTimer = setTimeout(async () => {
      try {
        const { matches } = await api('leads/duplicates', { method: 'POST', data: { phone: phone.value, email: email.value } });
        if (request !== lookup) return;
        box.replaceChildren(...matches.map(row => {
          const line = node('p', 'This ' + row.by + ' is already saved as ' + row.name + (row.archived ? ' (archived). ' : '. '));
          const link = relatedLink('Open contact', 'people', row.id);
          link.addEventListener('click', () => createDialog.close());
          line.append(link);
          return line;
        }));
        box.hidden = !matches.length;
      } catch { box.hidden = true; }
    }, 400);
  }
  for (const name of ['phone', 'email']) createForm.elements[name].addEventListener('input', checkDuplicates);
  createForm.elements.contactId.addEventListener('change', checkDuplicates);

  const pasted = byId('lead-paste-text');
  const found = byId('lead-paste-found');
  const forget = () => { found.replaceChildren(); found.hidden = true; };
  pasted.addEventListener('input', forget);
  byId('lead-paste-read').addEventListener('click', () => {
    const result = readEnquiry(pasted.value, getWorkspace()?.listings ?? []);
    found.hidden = false;
    if (!result.found) {
      found.replaceChildren(node('p', 'No name, phone, email or listing found. Type the details below.', 'form-note'));
      return;
    }
    const use = button('Use these details', () => {
      const controls = createForm.elements;
      for (const key of ['name', 'phone', 'email']) if (result[key]) controls[key].value = result[key];
      if (result.incompletePhone) controls.phone.value = result.incompletePhone;
      if (result.listingId) controls.listingId.value = result.listingId;
      if (!controls.message.value.trim()) controls.message.value = pasted.value.trim().slice(0, 2000);
      byId('lead-paste').open = false;
      forget();
      checkDuplicates();
      (result.incompletePhone ? controls.phone : controls.name).focus();
    });
    found.replaceChildren(node('p', 'Found, please check:'), facts([['Name', result.name || 'Not found'], ['Phone', result.phone || result.incompletePhone || 'Not found'],
      ['Email', result.email || 'Not found'], ['Listing', result.listing || 'Not found']]),
      ...(result.incompletePhone ? [node('p', 'That phone number has a digit missing or too many. Correct it before you save.', 'form-note')] : []),
      ...(result.otherNumbers ? [node('p', 'The message has more than one phone number. Check this is theirs.', 'form-note')] : []), use);
  });

  function blank() {
    createForm.reset();
    attempt = undefined;
    choices(createForm.elements.contactId, people(), '');
    contactPicker(createForm.elements.contactId, api);
    choices(createForm.elements.listingId, listings(), '');
    byId('lead-paste').open = false;
    forget();
    checkDuplicates();
    feedback('lead-create-feedback');
  }
  let added = 0;
  function openCreate() {
    blank();
    added = 0;
    byId('lead-create-saved').hidden = true;
    chooseSource(remembered());
    createDialog.showModal();
    createForm.elements.name.focus();
  }

  createForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (pending) return;
    const another = event.submitter?.value === 'another';
    const raw = { ...Object.fromEntries(new FormData(createForm)), source };
    if (!raw.contactId && !raw.name.trim()) {
      feedback('lead-create-feedback', 'Choose a contact or enter a name.');
      return;
    }
    const signature = JSON.stringify(raw);
    if (attempt?.signature !== signature) attempt = { signature, id: crypto.randomUUID() };
    pending = true;
    const submit = event.submitter ?? createForm.querySelector('button[type=submit]');
    const done = SylonUI.beginButton(submit);
    try {
      const result = await api('leads', { method: 'POST', data: { ...raw, consent: raw.consent === 'on', externalId: attempt.id } });
      await done?.('Enquiry saved.');
      remember();
      if (another) {
        // Show days: the source and listing usually stay the same.
        const listing = raw.listingId;
        blank();
        createForm.elements.listingId.value = listing;
        added += 1;
        const saved = byId('lead-create-saved');
        saved.textContent = (raw.name.trim() ? raw.name.trim() + ' saved. ' : 'Saved. ') + added + (added === 1 ? ' enquiry' : ' enquiries') + ' added.';
        saved.hidden = false;
        createForm.elements.name.focus();
        await onChanged();
        if (currentPage === 'leads') await loadQueue();
        return;
      }
      createDialog.close();
      await onChanged();
      leadFilter.value = '';
      if (currentPage === 'leads') await loadQueue();
      location.hash = '#leads/' + result.id;
    } catch (error) { feedback('lead-create-feedback', error.message); }
    finally { pending = false; done?.(); }
  });

  byId('lead-new').addEventListener('click', openCreate);
  byId('lead-first').querySelector('button').addEventListener('click', openCreate);
  for (const [control, filter] of [[byId('answer-all'), ''], [byId('answer-team').querySelector('a'), 'overdue']]) {
    control.addEventListener('click', event => { event.preventDefault(); openQueue(filter); });
  }
  byId('overview-enquiry').addEventListener('click', event => {
    event.preventDefault();
    openCreate();
  });
  byId('lead-forward').addEventListener('click', () => {
    forwardForm.reset();
    feedback('lead-forward-feedback');
    forwardDialog.showModal();
    forwardForm.elements.text.focus();
  });
  byId('lead-forward-close').addEventListener('click', () => { if (!pending) forwardDialog.close(); });
  forwardForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (pending) return;
    pending = true;
    const submit = forwardForm.querySelector('button[type=submit]');
    submit.disabled = true;
    feedback('lead-forward-feedback');
    try {
      const { id } = await api('leads/forwarded-email', { method: 'POST', data: { text: forwardForm.elements.text.value } });
      forwardDialog.close();
      leadFilter.value = '';
      await onChanged();
      location.hash = '#leads/' + id;
    } catch (error) { feedback('lead-forward-feedback', error.message); }
    finally { pending = false; submit.disabled = false; }
  });
  byId('lead-create-close').addEventListener('click', () => { if (!pending) createDialog.close(); });
  for (const dialog of [createDialog, forwardDialog]) dialog.addEventListener('cancel', event => { if (pending) event.preventDefault(); });
  detail.addEventListener('click', event => {
    if (event.target.closest('a[href^="#"]')) enquiry.close({ restore: false });
  });
  byId('lead-refresh').addEventListener('click', async event => {
    const done = SylonUI.beginButton(event.currentTarget);
    if (done) done(await loadQueue() ? 'Enquiries refreshed.' : undefined);
  });
  for (const control of [leadFilter, agentFilter]) control.addEventListener('change', () => { rememberFilters(); loadQueue(); });

  function distributionEditor(config = { mode: 'queue' }, allowPool = true) {
    const region = node('div', '', 'lead-rule-body');
    const mode = select(modes.filter(([key]) => allowPool || key !== 'pool'), config.mode);
    const agent = select([['', 'Choose an agent'], ...named(settings.members)], config.agentId ?? '');
    const team = select([['', 'Choose a team'], ...named(settings.teams)], config.teamId ?? '');
    const minutes = input('number', config.minutes ?? 10);
    minutes.min = '1';
    minutes.max = '1440';
    const agentField = field('Agent', agent);
    const teamField = field('Team', team);
    const windowField = field('Claim window (minutes)', minutes);
    const fallback = node('fieldset', '', 'lead-fieldset');
    let nested;
    if (allowPool) {
      nested = distributionEditor(config.fallback, false);
      fallback.append(node('legend', 'When the claim window expires'), nested.region);
    }
    const sync = () => {
      agentField.hidden = mode.value !== 'agent';
      teamField.hidden = !['rotation', 'pool'].includes(mode.value);
      fallback.hidden = windowField.hidden = mode.value !== 'pool';
      agent.required = !agentField.hidden;
      team.required = !teamField.hidden;
      minutes.required = !windowField.hidden;
      if (nested) nested.setEnabled(!fallback.hidden);
    };
    mode.addEventListener('change', sync);
    region.append(field('Assign to', mode), agentField, teamField, windowField);
    if (allowPool) region.append(fallback);
    sync();
    return {
      region,
      setEnabled(enabled) { for (const control of region.querySelectorAll('input,select')) control.disabled = !enabled; },
      read() {
        if (mode.value === 'agent') return { mode: mode.value, agentId: agent.value };
        if (mode.value === 'rotation') return { mode: mode.value, teamId: team.value };
        if (mode.value === 'pool') return { mode: mode.value, teamId: team.value, minutes: Number(minutes.value), fallback: nested.read() };
        return { mode: 'queue' };
      }
    };
  }

  function ruleEditor(rule = {}, open = false) {
    const wrapper = node('details', '', 'lead-rule');
    wrapper.open = open;
    const title = node('summary', rule.label || 'New rule');
    const body = node('div', '', 'lead-rule-body');
    const name = input('text', rule.label);
    name.required = true;
    name.maxLength = 80;
    name.addEventListener('input', () => { title.textContent = name.value || 'New rule'; });
    name.addEventListener('invalid', () => { wrapper.open = true; });
    const enabled = input('checkbox', rule.enabled !== false);
    const type = select([['', 'Any enquiry type'], ...types.map(value => [value, value])], rule.type ?? '');
    const kind = select([['', 'Any activity'], ...kinds], rule.kind ?? '');
    const territory = input('text', rule.territory);
    territory.maxLength = 120;
    const tag = input('text', rule.tag);
    tag.maxLength = 35;
    const minimum = input('number', rule.minPrice);
    const maximum = input('number', rule.maxPrice);
    for (const control of [minimum, maximum]) {
      control.min = '0';
      control.max = '1000000000000';
      control.step = '1';
    }
    const controls = node('div', '', 'crm-fields');
    controls.append(field('Enquiry type', type), field('Activity', kind), field('Territory contains', territory), field('Tag', tag),
      field('Minimum price (R)', minimum), field('Maximum price (R)', maximum));
    const move = delta => {
      const next = delta < 0 ? wrapper.previousElementSibling : wrapper.nextElementSibling;
      if (next) ruleList.insertBefore(delta < 0 ? wrapper : next, delta < 0 ? next : wrapper);
    };
    const actions = node('div', '', 'crm-actions');
    actions.append(button('Move up', () => move(-1)), button('Move down', () => move(1)), button('Remove rule', () => wrapper.remove()));
    const target = distributionEditor(rule.distribution);
    body.append(field('Rule name', name), field('Rule enabled', enabled, 'lead-checkbox'), controls, target.region, actions);
    body.addEventListener('invalid', () => { wrapper.open = true; }, true);
    wrapper.append(title, body);
    wrapper.read = () => ({
      id: rule.id, label: name.value, enabled: enabled.checked, type: type.value, kind: kind.value, territory: territory.value,
      tag: tag.value, minPrice: minimum.value === '' ? null : Number(minimum.value),
      maxPrice: maximum.value === '' ? null : Number(maximum.value), distribution: target.read()
    });
    return wrapper;
  }

  function selectedSource() { return settings?.sources.find(row => row.id === sourceSelect.value); }

  function renderSource() {
    const source = selectedSource();
    const controls = sourceForm.elements;
    controls.label.value = source?.label ?? '';
    controls.enabled.checked = source?.enabled ?? true;
    controls.kind.value = ['website', 'email', 'portal'].includes(source?.kind) ? source.kind : 'website';
    controls.responseMinutes.value = source?.responseMinutes ?? 30;
    controls.approved.checked = source?.kind === 'portal' && source.enabled;
    byId('routing-kind-label').hidden = Boolean(source);
    byId('routing-approved-label').hidden = (source?.kind ?? controls.kind.value) !== 'portal';
    choices(controls.listingId, listings(), source?.listingId ?? '');
    choices(previewForm.elements.listingId, listings(), '');
    ruleList.replaceChildren(...(source?.rules ?? []).map(rule => ruleEditor(rule)));
    const fallback = distributionEditor(source?.fallback);
    byId('routing-fallback').replaceChildren(fallback.region);
    readFallback = fallback.read;
    byId('routing-preview-result').textContent = '';
    previewForm.querySelector('button').disabled = !source;
    byId('routing-key-label').hidden = true;
    byId('routing-key').value = '';
    const external = byId('routing-connection');
    external.hidden = !source?.webhookPath;
    if (source?.webhookPath) {
      byId('routing-webhook').value = location.origin + source.webhookPath;
      byId('routing-token').textContent = source.connected ? 'Rotate integration key' : 'Generate integration key';
    }
    const formLink = byId('routing-form-link');
    formLink.hidden = !source?.formPath || !source.enabled;
    if (source?.formPath) formLink.href = source.formPath;
    const health = byId('routing-health');
    health.hidden = !source;
    if (source) {
      const { received, duplicates, failed, lastReceivedAt, lastFailure } = source.health;
      const queue = node('a', 'Review unassigned enquiries');
      queue.href = '#leads';
      queue.addEventListener('click', event => { event.preventDefault(); openQueue('review'); });
      health.replaceChildren(node('strong', 'Source health'), node('p', received + ' received · ' + duplicates + ' duplicates · ' + failed + ' failed'),
        node('p', lastReceivedAt ? 'Last received ' + dates.format(new Date(lastReceivedAt)) : 'Waiting for the first enquiry'), queue);
      if (lastFailure) health.append(node('p', 'Last failure · ' + lastFailure, 'form-note'));
    }
  }

  function renderAvailability() {
    const chosen = availableForm.elements.agentId.value;
    choices(availableForm.elements.agentId, named(settings.members), chosen);
    const agent = availableForm.elements.agentId;
    if (!agent.value && agent.options.length) agent.selectedIndex = 0;
    const current = settings.availability[agent.value];
    availableForm.elements.enabled.checked = current?.enabled ?? true;
    availableForm.elements.start.value = current?.start ?? '00:00';
    availableForm.elements.end.value = current?.end ?? '23:59';
    for (const day of availableForm.querySelectorAll('[name=days]')) day.checked = current?.days?.includes(day.value) ?? true;
    byId('routing-availability').hidden = !settings.members.length;
  }

  async function loadSettings(id) {
    const request = ++settingsRequest;
    try {
      const result = await api('leads/settings');
      if (request !== settingsRequest) return;
      settings = result;
      choices(sourceSelect, [...settings.sources.map(row => [row.id, row.label]), ['', 'Add a source']], id ?? (sourceSelect.value || 'manual'));
      renderSource();
      renderAvailability();
    } catch (error) { feedback('routing-feedback', error.message); }
  }

  sourceSelect.addEventListener('change', () => { feedback('routing-feedback'); renderSource(); });
  sourceForm.elements.kind.addEventListener('change', event => { byId('routing-approved-label').hidden = event.target.value !== 'portal'; });
  byId('routing-add-rule').addEventListener('click', () => {
    if (ruleList.children.length >= 30) return;
    const rule = ruleEditor({}, true);
    ruleList.append(rule);
    rule.querySelector('input').focus();
  });
  sourceForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (!settings || pending) return;
    const current = selectedSource();
    const raw = Object.fromEntries(new FormData(sourceForm));
    const done = SylonUI.beginButton(event.submitter ?? sourceForm.querySelector('[type=submit]'));
    if (!done) return;
    pending = true;
    try {
      const result = await api('leads/settings', { method: 'POST', data: {
        action: 'save-source', id: current?.id, version: current?.version, label: raw.label, kind: raw.kind,
        listingId: raw.listingId, enabled: raw.enabled === 'on', approved: raw.approved === 'on', responseMinutes: Number(raw.responseMinutes),
        rules: Array.from(ruleList.children, row => row.read()), fallback: readFallback()
      } });
      await loadSettings(result.source.id);
      feedback('routing-feedback', 'Source settings saved.');
      done('Source settings saved.');
    } catch (error) { feedback('routing-feedback', error.message); }
    finally { done(); pending = false; }
  });
  previewForm.addEventListener('submit', async event => {
    event.preventDefault();
    const source = selectedSource();
    if (!source) return;
    const raw = Object.fromEntries(new FormData(previewForm));
    const done = SylonUI.beginButton(event.submitter ?? previewForm.querySelector('[type=submit]'));
    if (!done) return;
    const result = byId('routing-preview-result');
    result.textContent = 'Testing saved rules…';
    try {
      const route = await api('leads/preview', { method: 'POST', data: { ...raw, sourceId: source.id, tags: values(raw.tags), samplePrice: raw.samplePrice === '' ? null : Number(raw.samplePrice) } });
      const team = settings.teams.find(row => row.id === route.pool?.teamId);
      const owner = settings.members.find(row => row.id === route.ownerId);
      result.textContent = route.reason + ' · ' + (owner?.name ?? (team ? team.name + ' lead pool' : 'Manager review'));
      done('Routing preview ready.');
    } catch (error) { result.textContent = error.message; }
    finally { done(); }
  });
  byId('routing-token').addEventListener('click', async () => {
    const source = selectedSource();
    if (!source || pending || (source.connected && !confirm('Rotate the key? The previous key will stop working.'))) return;
    pending = true;
    try {
      const result = await api('leads/settings', { method: 'POST', data: { action: 'rotate-key', sourceId: source.id } });
      if (selectedSource()?.id !== source.id) return;
      source.connected = true;
      byId('routing-token').textContent = 'Rotate integration key';
      byId('routing-key-label').hidden = false;
      byId('routing-key').value = result.key;
      byId('routing-key').select();
      feedback('routing-feedback', 'Copy this key to the authorised integration.');
    } catch (error) { feedback('routing-feedback', error.message); }
    finally { pending = false; }
  });
  availableForm.elements.agentId.addEventListener('change', renderAvailability);
  availableForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (pending) return;
    const raw = new FormData(availableForm);
    const data = { ...Object.fromEntries(raw), action: 'availability', days: raw.getAll('days'), enabled: raw.has('enabled') };
    const done = SylonUI.beginButton(event.submitter ?? availableForm.querySelector('[type=submit]'));
    if (!done) return;
    pending = true;
    try {
      await api('leads/settings', { method: 'POST', data });
      settings.availability[data.agentId] = { days: data.days, start: data.start, end: data.end, enabled: data.enabled };
      feedback('routing-feedback', 'Availability saved.');
      done('Availability saved.');
    } catch (error) { feedback('routing-feedback', error.message); }
    finally { done(); pending = false; }
  });

  return {
    workspaceChanged() {
      if (!settings || currentPage !== 'routing') return;
      const saved = selectedSource();
      const listing = sourceForm.elements.listingId;
      choices(listing, listings(), listing.value || saved?.listingId || '');
      const sample = previewForm.elements.listingId;
      choices(sample, listings(), sample.value);
    },
    // Records changed while the page stayed open, such as examples being removed on the Overview.
    refresh: () => loadQueue({ quiet: true }),
    setSession(value) {
      session = value;
      byId('leads-settings').hidden = !may('lead.settings');
      byId('lead-forward').hidden = !may('lead.route');
      leadFilter.querySelector('[value=review]').hidden = !may('lead.route');
      const queueShown = () => !document.hidden && (currentPage === 'leads' || currentPage === 'overview') && !detail.open;
      setInterval(() => { if (queueShown() && (live?.pollDue('leads') ?? true)) loadQueue({ quiet: true }); }, 30_000);
      live?.onChange(topics => { if (topics.has('leads') && queueShown()) { loadQueue({ quiet: true }); refreshRecommendations(); } });
    },
    navigate(page, id) {
      const entering = currentPage !== page;
      currentPage = page;
      if (page !== 'leads' || !id) enquiry.leave();
      if (entering && (page === 'leads' || page === 'overview')) loadQueue();
      if (page === 'leads' && id) enquiry.load(id, () => api('leads/' + id), renderLead);
      if (page === 'routing' && may('lead.settings')) loadSettings();
      else {
        byId('routing-key-label').hidden = true;
        byId('routing-key').value = '';
      }
    }
  };
}
