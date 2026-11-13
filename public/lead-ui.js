import { sourceWorkLinks } from './work-ui.js';
import { button, choices, feedback, node, relatedLink, values } from './crm.js';

const byId = id => document.getElementById(id);
const types = ['Buyer', 'Seller', 'Tenant', 'Landlord', 'Other'];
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
  if (lead.status === 'worked') return 'Worked';
  if (lead.pool) return 'Available to claim';
  if (lead.ownerId) return members.find(row => row.id === lead.ownerId)?.name ?? 'Assigned';
  return 'Manager review';
}

export function setupLeads({ api, getWorkspace, onChanged, startWork, openAppointment, refreshRecommendations }) {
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
  let session;
  let settings;
  let readFallback;
  let currentPage;
  let listRequest = 0;
  let detailRequest = 0;
  let settingsRequest = 0;
  let pending = false;
  let attempt;
  const manager = () => session?.workspace?.role !== 'agent';
  const people = () => [['', 'No contact selected'], ...named((getWorkspace()?.people ?? []).filter(row => !row.archived))];
  const listings = () => [['', 'No listing selected'], ...(getWorkspace()?.listings ?? []).map(row => [row.id, row.title])];

  function openQueue(filter = '') {
    leadFilter.value = filter;
    if (location.hash !== '#leads') location.hash = '#leads';
    else loadQueue();
  }

  function showAlerts(result) {
    const urgent = byId('lead-overview-alert');
    urgent.replaceChildren();
    const link = node('a');
    const attention = manager() ? result.count.overdue || result.count.unassigned : result.count.overdue;
    if (!attention) {
      urgent.hidden = true;
      return;
    }
    const filter = result.count.overdue ? 'overdue' : 'review';
    link.href = '#leads';
    link.textContent = result.count.overdue
      ? result.count.overdue + (result.count.overdue === 1 ? ' lead is overdue' : ' leads are overdue')
      : result.count.unassigned + (result.count.unassigned === 1 ? ' lead needs assignment' : ' leads need assignment');
    link.addEventListener('click', event => {
      event.preventDefault();
      openQueue(filter);
    });
    urgent.append(link);
    urgent.hidden = false;
  }

  async function loadQueue({ quiet = false } = {}) {
    const sequence = ++listRequest;
    const selected = currentPage === 'leads' ? leadFilter.value : '';
    const summary = byId('lead-summary');
    if (!quiet && currentPage === 'leads') summary.textContent = 'Loading enquiries…';
    try {
      const result = await api('leads?filter=' + encodeURIComponent(selected));
      if (sequence !== listRequest) return;
      showAlerts(result);
      if (currentPage !== 'leads') return;
      summary.textContent = result.total ? result.total + (result.total === 1 ? ' enquiry' : ' enquiries') +
        (result.total > result.leads.length ? ' · showing the 100 most recent' : '') : 'No enquiries match this view.';
      const alert = byId('lead-alert');
      alert.replaceChildren();
      const newest = selected === '' && result.leads.find(row => row.status === 'open');
      if (newest) alert.append(node('span', 'Most recent · '), relatedLink(newest.name || 'Open enquiry', 'leads', newest.id));
      alert.hidden = !newest;
      byId('lead-records').replaceChildren(...result.leads.map(lead => {
        const item = node('li');
        const link = relatedLink('', 'leads', lead.id);
        link.className = 'record';
        const title = node('span', '', 'record-main');
        title.append(node('strong', lead.name || 'Enquiry needs review', 'record-title'));
        const kind = kinds.find(([key]) => key === lead.kind)?.[1];
        title.append(node('span', [lead.source, kind, lead.territory].filter(Boolean).join(' · '), 'record-detail'));
        const label = status(lead, result.members);
        link.append(title, node('span', lead.escalatedAt && lead.status === 'open' ? 'Overdue · ' + label : label,
          lead.escalatedAt && lead.status === 'open' ? 'record-status urgency overdue' : 'record-status'));
        item.append(link);
        return item;
      }));
    } catch (error) {
      if (sequence === listRequest && !quiet) summary.textContent = error.message;
    }
  }

  function actionControls(lead, members, teams) {
    const result = node('div', '', 'crm-form');
    if (lead.status !== 'open') return result;
    const actions = node('div', '', 'crm-actions');
    const send = data => updateLead(lead.id, data);
    const team = teams.find(row => row.id === lead.pool?.teamId);
    if (team?.memberIds.includes(session?.account.id)) actions.append(button('Claim enquiry', () => send({ action: 'claim' })));
    if (lead.ownerId && (manager() || lead.ownerId === session?.account.id)) actions.append(button('Release enquiry', () => send({ action: 'release' })));
    if (manager() || lead.ownerId === session?.account.id) actions.append(button('Mark worked', () => send({ action: 'worked' })));
    if (actions.children.length) result.append(actions);
    if (manager()) {
      const add = (label, options, action, key, selected = '') => {
        const picker = select(options, selected);
        result.append(field(label, picker), button(action, () => send({ action: key, [key === 'assign' ? 'ownerId' : key === 'link-contact' ? 'contactId' : 'listingId']: picker.value })));
      };
      add('Assign to', [['', 'Manager review queue'], ...named(members)], 'Save assignment', 'assign', lead.ownerId);
      if (!lead.contactId) add('Resolve contact', people(), 'Link contact', 'link-contact');
      if (!lead.listingId && lead.listingReference && !lead.ownerId && !lead.pool) add('Resolve listing', listings(), 'Link listing', 'link-listing');
      if (!lead.ownerId && !lead.pool && !lead.reviewReason) result.append(button('Run routing again', () => send({ action: 'route-again' })));
    }
    return result;
  }

  function renderLead({ lead, members, teams, ...work }) {
    byId('lead-detail-title').textContent = lead.name || 'Enquiry needs review';
    const content = node('div', '', 'lead-detail');
    const properties = [
      ['Source', lead.source], ['Event', kinds.find(([key]) => key === lead.kind)?.[1]], ['Enquiry type', lead.type],
      ['Assignment', status(lead, members)], ['Routing reason', lead.routingReason],
      ['Received', dates.format(new Date(lead.receivedAt))], ['Response due', dates.format(new Date(lead.responseDueAt))],
      ['Claim by', lead.pool && dates.format(new Date(lead.pool.claimUntil))],
      ['Consent', lead.consent.tracking ? 'Consented property activity' : lead.consent.contactAboutEnquiry ? 'Contact about this enquiry' : 'No permission recorded'],
      ['Listing match', lead.listingMatch], ['Phone', lead.phone], ['Email', lead.email], ['Message', lead.message],
      ['Last email reply', lead.lastEmailReplyAt && dates.format(new Date(lead.lastEmailReplyAt))],
      ['Campaign', [lead.campaign.source, lead.campaign.medium, lead.campaign.campaign].filter(Boolean).join(' · ')]
    ];
    const fields = node('dl', '', 'detail-fields');
    for (const [label, value] of properties) {
      if (!value) continue;
      const row = node('div');
      row.append(node('dt', label), node('dd', value));
      fields.append(row);
    }
    content.append(fields);
    if (lead.reviewReason) content.append(node('p', lead.reviewReason, 'notice'));
    const links = node('div', '', 'crm-actions');
    if (lead.contactId) links.append(relatedLink('Open contact', 'people', lead.contactId));
    if (lead.listingId) links.append(relatedLink('Open listing', 'listings', lead.listingId));
    if (lead.inboxThreadId) links.append(relatedLink('Open inbox conversation', 'inbox', lead.inboxThreadId));
    if (lead.canLogEmailReply) {
      links.append(button('Record email reply', () => updateLead(lead.id, { action: 'log-email-reply' })));
    }
    links.append(...sourceWorkLinks(work));
    const refs = { leadId: lead.id, contactId: lead.contactId, listingId: lead.listingId, threadId: lead.inboxThreadId || '' };
    links.append(button('Add follow-up', () => { detail.close(); startWork('tasks', refs); }),
      button('Book viewing', () => { detail.close(); openAppointment({ ...refs, title: ('Viewing · ' + (lead.name || 'Enquiry')).slice(0, 120) }); }));
    if (lead.status === 'open') links.append(button('Prioritise lead', async event => {
      try {
        await api('recommendations/' + lead.id, { method: 'POST', data: { action: 'prioritise' } });
        event.target.textContent = 'Prioritised';
        await refreshRecommendations();
      } catch (error) { feedback('lead-detail-feedback', error.message); }
    }));
    if (lead.contactId || lead.listingId) links.append(button('New deal', () => { detail.close(); startWork('deals', refs); }));
    if (links.children.length) content.append(links);
    const timeline = node('ol', '', 'lead-timeline');
    for (const event of [...lead.history].reverse()) {
      timeline.append(node('li', dates.format(new Date(event.at)) + ' · ' + event.reason));
    }
    content.append(node('h3', 'Enquiry timeline'), timeline, actionControls(lead, members, teams));
    byId('lead-detail-content').replaceChildren(content);
    feedback('lead-detail-feedback');
    if (!detail.open) {
      detail.showModal();
      byId('lead-detail-title').focus();
    }
  }

  async function loadDetail(id) {
    const sequence = ++detailRequest;
    try {
      const result = await api('leads/' + id);
      if (sequence === detailRequest && location.hash === '#leads/' + id) renderLead(result);
    } catch (error) {
      if (sequence === detailRequest) {
        if (detail.open) detail.close();
        byId('lead-summary').textContent = error.message;
      }
    }
  }

  async function updateLead(id, data) {
    if (pending) return;
    pending = true;
    try {
      await api('leads/' + id, { method: 'POST', data });
      await loadQueue();
      await loadDetail(id);
    } catch (error) { feedback('lead-detail-feedback', error.message); }
    finally { pending = false; }
  }

  function openCreate() {
    createForm.reset();
    attempt = undefined;
    choices(createForm.elements.contactId, people(), '');
    choices(createForm.elements.listingId, listings(), '');
    feedback('lead-create-feedback');
    createDialog.showModal();
    createForm.elements.name.focus();
  }

  createForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (pending) return;
    const raw = Object.fromEntries(new FormData(createForm));
    if (!raw.contactId && !raw.name.trim()) {
      feedback('lead-create-feedback', 'Choose a contact or enter a name.');
      return;
    }
    const signature = JSON.stringify(raw);
    if (attempt?.signature !== signature) attempt = { signature, id: crypto.randomUUID() };
    pending = true;
    const submit = createForm.querySelector('button[type=submit]');
    submit.disabled = true;
    try {
      const result = await api('leads', { method: 'POST', data: { ...raw, consent: raw.consent === 'on', externalId: attempt.id } });
      createDialog.close();
      await onChanged();
      leadFilter.value = '';
      location.hash = '#leads/' + result.id;
    } catch (error) { feedback('lead-create-feedback', error.message); }
    finally { pending = false; submit.disabled = false; }
  });

  byId('lead-new').addEventListener('click', openCreate);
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
  byId('lead-detail-close').addEventListener('click', () => { if (!pending) detail.close(); });
  for (const dialog of [createDialog, forwardDialog, detail]) dialog.addEventListener('cancel', event => { if (pending) event.preventDefault(); });
  detail.addEventListener('close', () => {
    detailRequest++;
    if (location.hash.startsWith('#leads/')) history.replaceState(null, '', '#leads');
  });
  byId('lead-refresh').addEventListener('click', () => loadQueue());
  leadFilter.addEventListener('change', () => loadQueue());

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
    pending = true;
    try {
      const result = await api('leads/settings', { method: 'POST', data: {
        action: 'save-source', id: current?.id, version: current?.version, label: raw.label, kind: raw.kind,
        listingId: raw.listingId, enabled: raw.enabled === 'on', approved: raw.approved === 'on', responseMinutes: Number(raw.responseMinutes),
        rules: Array.from(ruleList.children, row => row.read()), fallback: readFallback()
      } });
      await loadSettings(result.source.id);
      feedback('routing-feedback', 'Source settings saved.');
    } catch (error) { feedback('routing-feedback', error.message); }
    finally { pending = false; }
  });
  previewForm.addEventListener('submit', async event => {
    event.preventDefault();
    const source = selectedSource();
    if (!source) return;
    const raw = Object.fromEntries(new FormData(previewForm));
    const result = byId('routing-preview-result');
    result.textContent = 'Testing saved rules…';
    try {
      const route = await api('leads/preview', { method: 'POST', data: { ...raw, sourceId: source.id, tags: values(raw.tags), samplePrice: raw.samplePrice === '' ? null : Number(raw.samplePrice) } });
      const team = settings.teams.find(row => row.id === route.pool?.teamId);
      const owner = settings.members.find(row => row.id === route.ownerId);
      result.textContent = route.reason + ' · ' + (owner?.name ?? (team ? team.name + ' lead pool' : 'Manager review'));
    } catch (error) { result.textContent = error.message; }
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
    pending = true;
    try {
      await api('leads/settings', { method: 'POST', data });
      settings.availability[data.agentId] = { days: data.days, start: data.start, end: data.end, enabled: data.enabled };
      feedback('routing-feedback', 'Availability saved.');
    } catch (error) { feedback('routing-feedback', error.message); }
    finally { pending = false; }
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
    setSession(value) {
      session = value;
      byId('leads-settings').hidden = !manager();
      byId('lead-forward').hidden = !manager();
      leadFilter.querySelector('[value=review]').hidden = !manager();
      setInterval(() => {
        if (!document.hidden && (currentPage === 'leads' || currentPage === 'overview') && !detail.open) loadQueue({ quiet: true });
      }, 30_000);
    },
    navigate(page, id) {
      currentPage = page;
      if (page !== 'leads' && detail.open) detail.close();
      if (page === 'leads' || page === 'overview') loadQueue();
      if (page === 'leads' && id) loadDetail(id);
      if (page === 'routing' && manager()) loadSettings();
      else {
        byId('routing-key-label').hidden = true;
        byId('routing-key').value = '';
      }
    }
  };
}
