const defaultAccent = '#d23a00';
const storeKey = 'sylon-accent';
const colourPattern = /^#[\da-f]{6}$/i;

export function setupAppearance(preference) {
  const root = document.documentElement;
  const dialog = document.getElementById('appearance-dialog');
  const form = document.getElementById('appearance-form');
  const picker = document.getElementById('appearance-colour');
  const hex = document.getElementById('appearance-hex');
  let saved = defaultAccent;
  let preview = defaultAccent;

  function show(colour) {
    preview = colour;
    const custom = colour !== defaultAccent;
    root.toggleAttribute('data-custom-accent', custom);
    if (custom) root.style.setProperty('--chosen-accent', colour);
    else root.style.removeProperty('--chosen-accent');
  }

  function setFields(colour) {
    picker.value = colour;
    hex.value = colour.toUpperCase();
    show(colour);
  }

  picker.addEventListener('input', () => setFields(picker.value));
  hex.addEventListener('input', () => {
    if (!colourPattern.test(hex.value)) return;
    picker.value = hex.value.toLowerCase();
    show(picker.value);
  });
  document.getElementById('appearance-reset').addEventListener('click', () => setFields(defaultAccent));
  document.getElementById('appearance-close').addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => show(saved));
  form.addEventListener('submit', event => {
    event.preventDefault();
    saved = preview;
    preference(storeKey, saved);
    dialog.close();
  });

  return {
    open() {
      if (dialog.open) return;
      setFields(saved);
      dialog.showModal();
      document.getElementById('appearance-title').focus({ preventScroll: true });
    },
    restore() {
      const stored = preference(storeKey);
      saved = colourPattern.test(stored ?? '') ? stored.toLowerCase() : defaultAccent;
      show(saved);
    }
  };
}
