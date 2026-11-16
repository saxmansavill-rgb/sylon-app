import { button, choices, feedback, node, relatedLink } from './crm.js';

const byId = id => document.getElementById(id);
const triggerOptions = [
  ['manual', 'Manual only'], ['lead-arrived', 'New enquiry'], ['property-activity', 'Property activity'],
  ['contact-updated', 'Contact stage or tags changed'], ['appointment-completed', 'Appointment completed'], ['daily', 'Daily']
];
const steps = [['task', 'Create a task'], ['note', 'Record a note'], ['assign', 'Assign an enquiry'], ['draft', 'Prepare a draft']];
const date = new Intl.DateTimeFormat('en-ZA', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Johannesburg' });
const statusText = { pending: 'Pending', completed: 'Completed', paused: 'Paused', skipped: 'Skipped', stopped: 'Stopped', failed: 'Failed', done: 'Done', draft: 'Draft ready' };

function field(label, name, value, options) {
  const wrapper = node('label', label, 'field');
  const control = node(options ? 'select' : 'input');
  control.name = name;
  if (options) choices(control, options, value);
  else control.value = value ?? '';
  wrapper.append(control);
  return wrapper;
}

function control(text) {
  const item = node('button', text, 'sylon-btn button primary');
  item.type = 'submit';
  return item;
}

function row(title, note, actions) {
  const item = node('li', '', 'crm-roster-row');
  const labels = node('div');
  labels.append(node('strong', title), node('span', note, 'record-detail'));
  const group = node('div', '', 'crm-actions');
  group.append(...actions);
  item.append(labels, group);
  return item;
}

export function setupWorkflows({ api, getWorkspace }) {
  const dialog = byId('workflow-dialog');
  const body = byId('workflow-dialog-body');
  const manager = () => session?.workspace?.role !== 'agent';
  let session;
  let page;
  let selected;
  let recapRequest = 0;
  let settings = [];
  let roster = [];
  let request = 0;
  let busy = false;
  let currentMode;
  const people = () => [['', 'Choose a contact'], ...(getWorkspace()?.people ?? []).filter(row => !row.archived).map(row => [row.id, row.name])];

  function show(title, ...children) {
    byId('workflow-dialog-title').textContent = title;
    feedback('workflow-dialog-error');
    body.replaceChildren(...children);
    if (!dialog.open) dialog.showModal();
  }

  function dismiss() {
    if (busy) return;
    dialog.close();
    if (currentMode === 'run' && page === 'workflows' && selected && !selected.startsWith('contact-')) {
      selected = '';
      history.replaceState(null, '', '#workflows');
    }
  }
  byId('workflow-close').addEventListener('click', dismiss);
  dialog.addEventListener('cancel', event => { event.preventDefault(); dismiss(); });

  async function perform(path, data, after = () => loadWorkflows(), trigger) {
    if (busy) return;
    const done = trigger && SylonUI.beginButton(trigger);
    busy = true;
    const controls = [...body.querySelectorAll('input,select,button,textarea')].filter(element => !element.disabled && element !== trigger);
    controls.forEach(element => { element.disabled = true; });
    try {
      const result = await api(path, { method: 'POST', data });
      await done?.('Workflow updated.');
      await after(result);
    } catch (error) { feedback(dialog.open ? 'workflow-dialog-error' : 'workflow-feedback', error.message); }
    finally {
      done?.();
      busy = false;
      controls.forEach(element => { element.disabled = false; });
    }
  }

  function stepEditor(step = { kind: 'task', delay: 0 }, container) {
    const box = node('fieldset', '', 'panel workflow-step');
    const fields = node('div', '', 'crm-fields');
    const kind = field('Action', 'kind', step.kind, steps);
    const delay = field('Delay after previous step (minutes)', 'delay', step.delay);
    delay.lastChild.type = 'number';
    delay.lastChild.min = 0;
    delay.lastChild.max = 43200;
    const text = field('Task, note or draft text', 'text', step.text);
    const target = field('Assign to', 'target', step.target || '', [['', 'Choose an agent'], ...roster.map(row => [row.id, row.name])]);
    const channel = field('Draft channel', 'channel', step.channel || 'WhatsApp', [['WhatsApp', 'WhatsApp'], ['Email', 'Email']]);
    const sync = () => {
      const choice = kind.lastChild.value;
      target.hidden = choice !== 'assign';
      text.hidden = !target.hidden;
      channel.hidden = choice !== 'draft';
    };
    kind.lastChild.addEventListener('change', sync);
    const remove = button('Remove step', () => { if (container.children.length > 1) box.remove(); });
    fields.append(kind, delay, text, target, channel);
    box.append(fields, remove);
    sync();
    return box;
  }

  function editor(rule) {
    currentMode = 'editor';
    const config = rule?.draft ?? { name: '', trigger: 'manual', conditions: {}, steps: [{ kind: 'task', delay: 0, text: '' }], stopOnReply: true };
    const form = node('form', '', 'crm-form');
    const general = node('div', '', 'crm-fields');
    general.append(
      field('Workflow name', 'name', config.name), field('Trigger', 'trigger', config.trigger, triggerOptions),
      field('Source equals', 'source', config.conditions.source), field('Contact tag', 'tag', config.conditions.tag),
      field('Contact stage', 'stage', config.conditions.stage || '', [['', 'Any stage'], ...['New','Working','Nurture','Client','Closed'].map(value => [value,value])]),
      field('Stop on a WhatsApp reply', 'stopOnReply', config.stopOnReply ? 'yes' : 'no', [['yes', 'Yes'], ['no', 'No']])
    );
    const sequence = node('div', '', 'crm-form');
    for (const step of config.steps) sequence.append(stepEditor(step, sequence));
    const preview = field('Preview contact', 'previewContact', '', people());
    const out = node('ul', '', 'records');
    const save = control('Save draft');
    save.value = 'save';
    const publish = control('Publish workflow');
    publish.value = 'publish';
    const actions = node('div', '', 'crm-actions');
    actions.append(save, publish);
    const read = () => ({
      name: form.elements.name.value, trigger: form.elements.trigger.value,
      conditions: Object.fromEntries(['source', 'tag', 'stage'].map(key => [key, form.elements[key].value])),
      stopOnReply: form.elements.stopOnReply.value === 'yes',
      steps: [...sequence.children].map(step => Object.fromEntries([...step.querySelectorAll('input,select')].map(item =>
        [item.name, item.name === 'delay' ? Number(item.value) : item.value])))
    });
    form.append(general, sequence, button('Add step', () => { if (sequence.children.length < 8) sequence.append(stepEditor(undefined, sequence)); }),
      preview, button('Preview without running', () => perform('workflows', { action: 'preview', config: read(), contactId: preview.lastChild.value }, result => {
        out.replaceChildren(...result.steps.map(step => row(steps.find(([key]) => key === step.kind)?.[1] ?? step.kind,
          step.afterMinutes + ' min · ' + (step.reason || 'Ready'), [])));
      })), out, actions);
    form.addEventListener('submit', event => {
      event.preventDefault();
      perform('workflows', { action: event.submitter?.value || 'save', id: rule?.id, revision: rule?.revision, config: read() },
        async () => { dialog.close(); await loadWorkflows(); }, event.submitter);
    });
    show(rule ? 'Edit ' + config.name : 'New workflow', form);
  }

  function start(rule) {
    currentMode = 'start';
    const form = node('form', '', 'crm-form');
    const contact = field('Contact', 'contactId', '', people());
    contact.lastChild.required = true;
    const lead = field('Enquiry', 'leadId', '', [['', 'No enquiry']]);
    let selection = 0;
    contact.lastChild.addEventListener('change', async () => {
      const id = contact.lastChild.value;
      const version = ++selection;
      choices(lead.lastChild, [['', 'No enquiry']], '');
      if (!id) return;
      try {
        const profile = await api('people/' + id);
        if (version === selection) choices(lead.lastChild, [['', 'No enquiry'], ...profile.leads.filter(row => row.kind === 'enquiry').map(row => [row.id, row.source + ' · ' + row.occurredAt.slice(0, 10)])], '');
      } catch (error) { if (version === selection) feedback('workflow-dialog-error', error.message); }
    });
    const attempt = { id: crypto.randomUUID() };
    form.append(contact, lead, control('Start workflow'));
    form.addEventListener('submit', event => {
      event.preventDefault();
      const data = Object.fromEntries(new FormData(form));
      perform('workflow-runs', { ...data, id: rule.id, requestId: attempt.id, action: 'start' }, async result => {
        dialog.close();
        if (location.hash === '#workflows/' + result.id) await loadWorkflows();
        else location.hash = '#workflows/' + result.id;
      }, event.submitter);
    });
    show('Start ' + rule.draft.name, form);
  }

  function showRun(run) {
    currentMode = 'run';
    const meta = node('p', run.contactName + ' · Version ' + run.version + ' · ' + (statusText[run.status] ?? run.status), 'form-note');
    const links = node('div', '', 'crm-context');
    if (run.contactId && run.contactName !== 'Contact unavailable') links.append(relatedLink('Open contact', 'people', run.contactId));
    if (run.leadId) links.append(relatedLink('Open enquiry', 'leads', run.leadId));
    if (run.threadId) links.append(relatedLink('Open conversation', 'inbox', run.threadId));
    const events = node('ul', '', 'records workflow-history');
    for (const item of run.history) {
      const actions = item.taskId ? [relatedLink('Open task', 'tasks', item.taskId)] : [];
      if (item.status === 'draft' && !item.review) {
        actions.push(button('Review draft', () => reviewDraft(run, item)));
      }
      const heading = (item.review === 'saved' ? 'Reviewed draft saved' : item.review === 'dismissed' ? 'Draft dismissed' :
        statusText[item.status] ?? item.status) + (item.channel ? ' · ' + item.channel : '');
      events.append(row(heading, [item.at ? date.format(new Date(item.at)) : '', item.reason, item.text].filter(Boolean).join(' · '), actions));
    }
    if (!events.children.length) events.append(row('Waiting for next step', run.dueAt ? date.format(new Date(run.dueAt)) : '', []));
    const controls = node('div', '', 'crm-actions');
    if (manager()) {
      const available = { pending: ['pause', 'stop'], paused: ['resume', 'stop'], failed: ['retry', 'stop'] }[run.status] ?? [];
      controls.append(...available.map(action => button(action[0].toUpperCase() + action.slice(1), () =>
        perform('workflow-runs', { action, id: run.id }, async () => { await loadWorkflows(run.id); }))));
    }
    show(run.name, meta, links, events, controls);
  }

  function reviewDraft(run, item) {
    currentMode = 'run';
    const form = node('form', '', 'crm-form');
    const edit = node('textarea');
    edit.name = 'draft';
    edit.value = item.text;
    edit.maxLength = 1800;
    edit.rows = 5;
    edit.required = true;
    const label = node('label', 'Draft text', 'field');
    label.append(edit);
    const save = (value, trigger) => perform('workflow-runs', { action: value, id: run.id, draftId: item.id, text: edit.value },
      async () => loadWorkflows(run.id), trigger);
    form.append(node('p', 'Check the linked contact and conversation before using this draft. Saving keeps it in the workflow history.', 'form-note'),
      label, control('Save reviewed draft'), button('Dismiss draft', () => save('dismiss-draft')),
      button('Back to run', () => showRun(run)));
    form.addEventListener('submit', event => { event.preventDefault(); save('review-draft', event.submitter); });
    show('Review ' + item.channel + ' draft', form);
  }

  async function loadWorkflows(forceId) {
    const sequence = ++request;
    const contact = selected?.startsWith('contact-') ? selected.slice(8) : '';
    const runsQuery = contact ? '?contact=' + encodeURIComponent(contact) : '';
    try {
      const [rules, runs] = await Promise.all([manager() ? api('workflows') : null, api('workflow-runs' + runsQuery)]);
      if (sequence !== request || page !== 'workflows') return;
      if (rules) {
        settings = rules.rows;
        roster = rules.members;
        byId('workflow-list').replaceChildren(...(settings.length ? settings.map(rule => row(rule.draft.name,
          rule.published ? (rule.paused ? 'Paused' : 'Published') + ' · Version ' + rule.published.version : 'Draft',
          [button('Edit', () => editor(rule)), ...(rule.published ? [
            button(rule.paused ? 'Resume' : 'Pause', () => perform('workflows', { action: rule.paused ? 'resume' : 'pause', id: rule.id })),
            ...(!rule.paused ? [button('Run for contact', () => start(rule))] : [])
          ] : [])])) : [row('No workflows yet', 'Create and preview a workflow to get started.', [])]));
      }
      const filter = byId('workflow-filter');
      filter.hidden = !contact;
      filter.textContent = contact ? 'Showing this contact’s workflow history.' : '';
      byId('workflow-run-list').replaceChildren(...(runs.rows.length ? runs.rows.map(run => row(run.name,
        run.contactName + ' · ' + (statusText[run.status] ?? run.status),
        [relatedLink('Open run', 'workflows', run.id)])) : [row('No runs yet', 'Published workflows appear here after a trigger or manual start.', [])]));
      const active = forceId || (!contact && selected);
      const run = active && runs.rows.find(row => row.id === active);
      if (run) showRun(run);
      else if (active) feedback('workflow-feedback', 'This workflow run is unavailable.');
    } catch (error) { if (sequence === request) feedback('workflow-feedback', error.message); }
  }

  async function loadAlerts() {
    try {
      const { rows } = await api('work-alerts');
      const count = byId('alerts-count');
      count.hidden = !rows.length;
      count.textContent = rows.length > 99 ? '99+' : String(rows.length);
      const label = rows.length ? 'Alerts, ' + rows.length + ' unread' : 'Alerts';
      byId('header-alerts').setAttribute('aria-label', label);
      if (page !== 'alerts') return;
      byId('alerts-summary').textContent = rows.length ? rows.length + (rows.length === 1 ? ' alert' : ' alerts') : 'You’re caught up.';
      byId('alerts-rows').replaceChildren(...rows.map(item => row(item.label, item.detail, [
        relatedLink('Open record', item.page, item.recordId),
        button('Dismiss', async () => {
          try { await api('work-alerts', { method: 'POST', data: { id: item.id } }); await loadAlerts(); }
          catch (error) { byId('alerts-summary').textContent = error.message; }
        })
      ])));
    } catch (error) { if (page === 'alerts') byId('alerts-summary').textContent = error.message; }
  }

  byId('workflow-new').addEventListener('click', () => editor());
  byId('alerts-refresh').addEventListener('click', loadAlerts);

  return {
    setSession(value) {
      session = value;
      byId('workflow-new').hidden = byId('workflow-rules').hidden = !manager();
      setInterval(() => { if (!document.hidden) loadAlerts(); }, 15000);
    },
    navigate(name, id) {
      if (page !== name && dialog.open) dialog.close();
      page = name;
      selected = id;
      request++;
      recapRequest++;
      if (name === 'workflows') loadWorkflows();
      loadAlerts();
    },
    async showRecap(contactId) {
      currentMode = 'recap';
      const sequence = ++recapRequest;
      try {
        const result = await api('contact-recap?contact=' + encodeURIComponent(contactId));
        if (sequence !== recapRequest) return;
        const list = node('ul', '', 'records workflow-history');
        list.append(...result.records.map(item => row(item.label, item.at || '', [relatedLink('Open source', item.page, item.id)])));
        const summary = node('div', '', 'crm-context');
        if (result.suggestion) summary.append(node('strong', 'Suggested next step'),
          relatedLink(result.suggestion.label, result.suggestion.page, result.suggestion.id));
        else summary.append(node('p', 'There is no open follow-up in the records you can see.', 'form-note'));
        show(result.contact + ' · Recap', summary, list);
      } catch (error) { if (sequence === recapRequest) show('Contact recap', node('p', error.message, 'notice')); }
    }
  };
}
