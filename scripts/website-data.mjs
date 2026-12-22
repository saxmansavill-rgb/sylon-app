// The fictional agency shown in the website's screenshots. Every person, street and figure is made up.
// It starts from the app's own demo dataset and takes out the "demo" labelling, then adds sources, WhatsApp
// chats and drawn (not photographed) property pictures.
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const clean = text => String(text)
  .replace(/Fictional demo record for exploring Sylon\.\s*/g, '')
  .replace(/Fictional demo enquiry added to the local workspace/g, 'Enquiry received')
  .replace(/Worked enquiry in the fictional demo history/g, 'First reply sent')
  .replace(/Demo workspace · assigned locally/g, 'Assigned to you')
  .replace(/ · Demo(?! agency)/g, '')
  .replace(/completed demo sale|completed in the demo history/g, m => m.startsWith('completed demo') ? 'completed sale' : 'completed')
  .replace(/Demo sale completed/g, 'Sale completed')
  .replace(/agreed demo letting fee/g, 'agreed letting fee')
  .replace(/saved in the demo calendar/g, 'saved in the calendar')
  .replace(/^Demo (sales|rentals)$/, (_, kind) => kind === 'sales' ? 'Sales' : 'Rentals')
  .replace(/@sylon-demo\.test/g, '@example.test');

function scrub(value) {
  if (typeof value === 'string') return clean(value);
  if (Array.isArray(value)) return value.filter(item => item !== 'Demo').map(scrub);
  if (!value || typeof value !== 'object') return value;
  const out = {};
  for (const [key, item] of Object.entries(value)) {
    if (key === 'demo' || key === 'demoDataset' || key === 'demoDatasets') continue;
    out[key === 'Demo property' ? 'Property' : key] = scrub(item);
  }
  if (out.name === 'Demo property') out.name = 'Property';
  return out;
}

export const sources = ['Website form', 'Property portal', 'WhatsApp', 'Email', 'Walk-in', 'Referral'];

// Chats for the team inbox. Times are minutes before now, so the WhatsApp reply window is open.
const chats = [
  ['Aisha Davids', '27 82 555 0141', 'owned', [
    ['in', 46, 'Hi, I saw Hillcrest Studio. Does the R12,500 rent include internet?'],
    ['out', 41, 'Hi Aisha, internet is not included. The studio is furnished and has one parking bay.'],
    ['in', 33, 'That works for me. Could I see it on Saturday morning?'],
    ['out', 29, 'Saturday at 10:00 is open. Shall I book it for you?'],
    ['in', 6, 'Yes please, 10:00 is perfect. Thank you!']]],
  ['Noah Dlamini', '27 83 555 0162', 'waiting', [
    ['in', 14, 'Is 8 Lantern Mews still available? We have a small dog, is that allowed?']]],
  ['Priya Pillay', '27 72 555 0118', 'waiting', [
    ['in', 52, 'Good morning. What deposit is needed for Willow Court?']]],
  ['Lindi Mokoena', '27 84 555 0187', 'owned', [
    ['in', 190, 'Could we do a video viewing of Harbour Loft first?'],
    ['out', 170, 'Of course. Tomorrow at 15:00 is booked for you.'],
    ['in', 160, 'Lovely, see you then.']]],
  ['Sipho Khumalo', '27 79 555 0103', 'owned', [
    ['in', 300, 'Please send me the application checklist for Pine Ridge.'],
    ['out', 280, 'I will send it through this afternoon.']]]
];

export async function buildWorkspace(appDirectory, now = new Date()) {
  const { addDemoData } = await import(pathToFileURL(join(appDirectory, 'src/demo-data.mjs')));
  const state = { listings: [], conversations: [], whatsappThreads: [], contacts: [], leads: [], tasks: [], calendar: [], deals: [] };
  addDemoData(state, { now });
  const workspace = scrub(state);
  workspace.whatsappThreads = [];
  const ago = minutes => new Date(now.valueOf() - minutes * 60000).toISOString();

  // Most enquiries are answered; the few still open have time left to reply.
  workspace.leads.forEach((lead, index) => {
    const source = sources[[2, 2, 0, 1, 3, 2, 0, 1, 5, 0, 1, 3, 4, 0, 1, 2, 3, 5, 0, 1][index]];
    lead.source = source;
    delete lead.escalatedAt;
    if (lead.status === 'worked') return;
    if (index < 5) {
      lead.receivedAt = lead.occurredAt = ago(8 + index * 6);
      lead.responseDueAt = ago(-(25 + index * 35));
    } else {
      lead.status = 'worked';
      lead.firstResponseAt = new Date(Date.parse(lead.receivedAt) + (6 + index % 9) * 60000).toISOString();
      lead.firstResponseOwnerId = lead.ownerId;
    }
  });
  const template = workspace.leadSources[0];
  workspace.leadSources = sources.map((label, index) => ({ ...template, id: 'source-' + index, label }));
  for (const lead of workspace.leads) lead.sourceId = 'source-' + sources.indexOf(lead.source);

  chats.forEach(([name, phone, status, lines], index) => {
    const contact = workspace.contacts.find(row => row.name === name);
    if (contact) contact.phones = ['+' + phone.replace(/ /g, '')];
    workspace.whatsappThreads.push({
      id: 'thread-' + index, contact: name, phone: phone.replace(/ /g, ''), phoneId: '100000000000001',
      messages: lines.map(([direction, minutes, text], line) => ({ id: 'wamid-' + index + '-' + line, text, at: ago(minutes), type: 'text',
        direction: direction === 'in' ? 'incoming' : 'outgoing', ...(direction === 'out' ? { delivery: 'delivered', agentId: 'local' } : {}) })),
      handoff: { status, openedAt: ago(lines.at(-1)[1]), manual: false },
      inbox: { contactId: contact?.id ?? '', history: [], notes: [], readBy: {} }
    });
  });
  return workspace;
}

// Flat evening illustrations of homes, one per listing, drawn here so that no real property or photo is shown.
export function houseSvg(index) {
  const skies = [['#2a1b52', '#b06ab3'], ['#14233f', '#5b7db1'], ['#3a1f3d', '#d9825f'], ['#10262c', '#4f9a94'], ['#231a4a', '#7c6cf0'], ['#2d2233', '#c98a7d']];
  const [top, low] = skies[index % skies.length];
  const walls = ['#e9e4ee', '#d8c9bb', '#c3ccd6', '#e4d6c8', '#cfc7dd', '#dfe3dc'][index % 6];
  const lit = '#ffd58a';
  const window_ = (x, y, w, h) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="3" fill="${lit}"/><path d="M${x + w / 2} ${y}v${h}M${x} ${y + h / 2}h${w}" stroke="#7a5a33" stroke-width="3"/>`;
  const shapes = [
    `<path d="M90 190 220 100 350 190z" fill="#2b2533"/><rect x="110" y="185" width="220" height="110" fill="${walls}"/>${window_(135, 210, 52, 44)}${window_(253, 210, 52, 44)}<rect x="203" y="230" width="34" height="65" fill="#4a3550"/>`,
    `<rect x="70" y="150" width="180" height="145" fill="${walls}"/><rect x="60" y="138" width="200" height="14" fill="#2b2533"/><rect x="250" y="200" width="110" height="95" fill="#8d8698"/>${window_(92, 172, 62, 46)}${window_(170, 172, 62, 46)}${window_(92, 238, 140, 40)}<rect x="266" y="222" width="78" height="73" fill="#3a3342"/>`,
    `<rect x="120" y="80" width="170" height="215" fill="${walls}"/>${[100, 148, 196, 244].map(y => window_(140, y, 50, 30) + window_(220, y, 50, 30) + `<rect x="132" y="${y + 34}" width="146" height="5" fill="#4a4453"/>`).join('')}`,
    `<path d="M60 200 140 130 220 200z" fill="#2b2533"/><path d="M200 185 285 115 370 185z" fill="#3a3342"/><rect x="72" y="195" width="136" height="100" fill="${walls}"/><rect x="208" y="180" width="150" height="115" fill="${walls}" opacity=".88"/>${window_(95, 220, 40, 40)}${window_(150, 220, 40, 40)}${window_(232, 205, 46, 36)}${window_(296, 205, 46, 36)}<rect x="262" y="248" width="34" height="47" fill="#4a3550"/>`
  ];
  const trees = [[36, 250, 30], [388, 262, 24], [62, 272, 18]].map(([x, y, r]) => `<rect x="${x - 3}" y="${y}" width="6" height="40" fill="#1a1420"/><circle cx="${x}" cy="${y}" r="${r}" fill="#1f3a33"/>`).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="420" height="340" viewBox="0 0 420 340"><defs><linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop stop-color="${top}"/><stop offset="1" stop-color="${low}"/></linearGradient></defs>
<rect width="420" height="340" fill="url(#s)"/><circle cx="${index % 2 ? 70 : 350}" cy="62" r="20" fill="#fff" opacity=".8"/>${shapes[index % shapes.length]}${trees}<rect y="294" width="420" height="46" fill="#141019"/></svg>`;
}
