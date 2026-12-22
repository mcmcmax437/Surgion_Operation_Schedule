// Account names for self-registration: Cyrillic only, stored as "Прізвище І.Б.".
// Accepts "Прізвище І.Б.", "Прізвище І. Б." or "Прізвище Імʼя По-батькові".

const CYRILLIC_WORD = /^[А-ЩЬЮЯЄІЇҐа-щьюяєіїґ'ʼ’-]+$/;

function capitalize(word) {
  const lower = word.toLocaleLowerCase("uk");
  return lower
    .split("-")
    .map((part) => (part ? part[0].toLocaleUpperCase("uk") + part.slice(1) : part))
    .join("-");
}

export function formatAccountName(input) {
  const raw = String(input || "").replace(/\s+/g, " ").trim();
  if (!raw) return { error: "Вкажіть прізвище та ініціали у форматі «Прізвище І.Б.»." };
  if (/[A-Za-z]/.test(raw)) {
    return { error: "Пишіть кирилицею (українськими літерами), не латиницею." };
  }
  const parts = raw.split(/[\s.]+/).filter(Boolean);
  if (parts.some((part) => !CYRILLIC_WORD.test(part))) {
    return { error: "Імʼя може містити лише українські літери, апостроф і дефіс." };
  }
  const [surname, ...rest] = parts;
  if (surname.replace(/['ʼ’-]/g, "").length < 2) {
    return { error: "Вкажіть прізвище повністю, наприклад «Шевченко Т.Г.»." };
  }
  // "ІБ" written without dots counts as two initials.
  const initials = rest.length === 1 && rest[0].length === 2 && rest[0] === rest[0].toLocaleUpperCase("uk")
    ? [...rest[0]]
    : rest.map((part) => part[0]);
  if (initials.length !== 2) {
    return { error: "Вкажіть прізвище та два ініціали (імʼя і по батькові): «Прізвище І.Б.»." };
  }
  const name = `${capitalize(surname).replace(/['’]/g, "ʼ")} ${initials.map((ch) => `${ch.toLocaleUpperCase("uk")}.`).join("")}`;
  return { name };
}
