const form = document.getElementById('enquiry-form');
const feedback = document.getElementById('enquiry-feedback');
let previous;
let externalId;

async function loadForm() {
  try {
    const response = await fetch(location.pathname + '/info');
    if (!response.ok) throw new Error('This enquiry form is unavailable.');
    const info = await response.json();
    const heading = document.getElementById('enquiry-title');
    heading.textContent = info.label;
    const property = document.getElementById('enquiry-property');
    property.textContent = info.listing;
    property.hidden = !info.listing;
    form.hidden = false;
    feedback.textContent = '';
  } catch (error) {
    feedback.textContent = error.message;
  }
}

form.addEventListener('submit', async event => {
  event.preventDefault();
  const submit = form.querySelector('[type="submit"]');
  if (submit.getAttribute('aria-busy') === 'true') return;
  const values = new FormData(form);
  const data = Object.fromEntries(values);
  if (!data.email.trim() && !data.phone.trim()) {
    feedback.textContent = 'Enter an email address or phone number.';
    form.elements.email.focus();
    return;
  }
  data.consent = values.has('consent');
  const params = new URLSearchParams(location.search);
  data.campaign = Object.fromEntries(['source', 'medium', 'campaign', 'term', 'content'].flatMap(key => {
    const value = params.get('utm_' + key)?.slice(0, 100);
    return value ? [[key, value]] : [];
  }));
  const signature = JSON.stringify(data);
  if (signature !== previous) {
    previous = signature;
    externalId = crypto.randomUUID();
  }
  const done = SylonUI.beginButton(submit);
  if (!done) return;
  const controls = [...form.elements].filter(control => control !== submit);
  for (const control of controls) control.disabled = true;
  feedback.textContent = 'Sending your enquiry…';
  try {
    const response = await fetch(location.pathname, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...data, externalId })
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Could not send your enquiry.');
    await done('Enquiry sent.');
    feedback.textContent = 'Your enquiry was sent to the agency.';
    form.hidden = true;
  } catch (error) {
    done();
    feedback.textContent = error.message + ' You can try again.';
  } finally {
    for (const control of controls) control.disabled = false;
  }
});

await loadForm();
