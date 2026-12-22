// A city or province among a buyer's areas matches every listing there, which is rarely meant by "Sea Point, Cape Town".
const wide = ['Cape Town', 'Johannesburg', 'Joburg', 'JHB', 'Pretoria', 'Tshwane', 'Durban', 'Ethekwini', 'Gqeberha', 'Port Elizabeth', 'East London',
  'Bloemfontein', 'Western Cape', 'Eastern Cape', 'Northern Cape', 'Gauteng', 'KwaZulu-Natal', 'Free State', 'Limpopo', 'Mpumalanga', 'North West'];
const key = text => text.toLowerCase().replace(/[^a-z]/g, '');
const wideKeys = new Set(wide.map(key));

// { places, rest } when a city or province is listed beside a smaller area; otherwise null.
export function wideAreas(text) {
  const parts = String(text).split(',').map(part => part.trim()).filter(Boolean);
  const places = parts.filter(part => wideKeys.has(key(part)));
  const rest = parts.filter(part => !wideKeys.has(key(part)));
  return places.length && rest.length ? { places, rest } : null;
}

// Sits right under the areas field. It only offers: a buyer may well want the suburb and the whole city.
export function areaHint(input) {
  const box = document.createElement('p');
  box.className = 'field-hint area-hint';
  box.setAttribute('role', 'status');
  const show = () => {
    const found = input.disabled ? null : wideAreas(input.value);
    box.replaceChildren();
    if (!found) return;
    const names = found.places.join(' and ');
    const leaveOut = document.createElement('button');
    leaveOut.type = 'button';
    leaveOut.textContent = 'Leave out ' + names;
    leaveOut.addEventListener('click', () => {
      input.value = found.rest.join(', ');
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.focus();
    });
    box.append('This also matches every listing in ' + names + '. ', leaveOut);
  };
  input.addEventListener('input', show);
  return { box, show };
}
