// The file side of importing (docs/importing.md): turning what was chosen into text, and the example files.

export const maxFileBytes = 2_500_000;
const tooLarge = 'This file is too large. Import up to 2 000 rows, about 2 MB, at a time.';
const workbook = 'This is an Excel workbook. In Excel, choose File, Save As, then CSV. Or copy the cells and paste them below.';

// UTF-8, with or without its marker; UTF-16 when the file says so; otherwise Windows-1252, as older Excel saves it.
export function decodeText(bytes) {
  if (bytes.length > maxFileBytes) throw new Error(tooLarge);
  if ((bytes[0] === 0x50 && bytes[1] === 0x4b) || (bytes[0] === 0xd0 && bytes[1] === 0xcf)) throw new Error(workbook);
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { return new TextDecoder('windows-1252').decode(bytes); }
}

// Fictional rows. The numbers keep their spaces so that a spreadsheet leaves the leading 0 alone.
export const examples = {
  contacts: [
    ['First name', 'Surname', 'Cell', 'Email', 'Type', 'Source', 'Notes'],
    ['Thandi', 'Mokoena', '082 000 0001', 'thandi@example.test', 'Buyer', 'Show day', 'Looking in Gardens'],
    ['Johan', 'van der Merwe', '083 000 0002', '', 'Seller', 'Referral', '']
  ],
  listings: [
    ['Title', 'Suburb', 'City', 'Price', 'For sale or to let', 'Status', 'Bedrooms', 'Bathrooms', 'Size', 'Description', 'Portal link'],
    ['18 Example Street', 'Gardens', 'Cape Town', 'R 2 450 000', 'For sale', 'Active', '3', '2', '140 m²', 'North facing with a garage', ''],
    ['4 Sample Road', 'Parkhurst', 'Johannesburg', 'R 18 500 pm', 'To let', 'Draft', '2', '1', '85 m²', '', '']
  ]
};

// Excel opens a .csv with the list separator of the computer: a semicolon where the decimal mark is a comma.
export const listSeparator = () => new Intl.NumberFormat().format(1.5).includes(',') ? ';' : ',';

export function exampleFile(kind, delimiter = listSeparator()) {
  return '\ufeff' + examples[kind].map(row => row.map(value => '"' + value.replaceAll('"', '""') + '"').join(delimiter)).join('\r\n') + '\r\n';
}
