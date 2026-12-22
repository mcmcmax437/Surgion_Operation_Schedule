// Account names have one form, "Прізвище І.Б.", in Ukrainian letters only, and
// one person has at most one active account. Without this, a doctor who forgot
// a password registered again under another email and got the default role.

import { staffNameKey } from "./staff-link.js";

export const NAME_FORMAT_HINT = "Вкажіть прізвище та ініціали у форматі «Прізвище І.Б.», наприклад: Шевченко Т.Г.";
export const NAME_LATIN_ERROR = "Пишіть прізвище та ініціали лише українськими літерами, без латиниці.";
export const NAME_LETTERS_ERROR = "Використовуйте лише українські літери: без цифр і символів ы, э, ъ, ё.";

const UA_LETTER = "А-ЩЬЮЯҐЄІЇа-щьюяґєії";
const SURNAME_PART = `[${UA_LETTER}]+(?:[ʼ'’][${UA_LETTER}]+)*`;
const SURNAME = `${SURNAME_PART}(?:-${SURNAME_PART})*`;
const INITIAL = `[${UA_LETTER}]`;
const SHORT_NAME = new RegExp(`^(${SURNAME})\\s+(${INITIAL})\\.?\\s*(${INITIAL})\\.?$`, "u");
const ALLOWED_CHARS = new RegExp(`^[${UA_LETTER}ʼ'’.\\-\\s]*$`, "u");

function capitalize(word) {
  return word.charAt(0).toLocaleUpperCase("uk") + word.slice(1).toLocaleLowerCase("uk");
}

// Accepts "Шевченко Т.Г.", "шевченко т. г.", "Шевченко ТГ" and returns the
// stored form "Шевченко Т.Г.". Refuses Latin letters, full names and anything
// that is not a surname with two initials.
export function parseShortName(input) {
  const text = String(input ?? "").replace(/\s+/g, " ").trim();
  if (!text) return { ok: false, error: NAME_FORMAT_HINT };
  if (/[A-Za-z]/.test(text)) return { ok: false, error: NAME_LATIN_ERROR };
  if (!ALLOWED_CHARS.test(text)) return { ok: false, error: NAME_LETTERS_ERROR };
  const match = SHORT_NAME.exec(text);
  if (!match) return { ok: false, error: NAME_FORMAT_HINT };
  const [, surname, first, second] = match;
  const cleanSurname = surname
    .replace(/['’]/g, "ʼ")
    .split("-")
    .map((part) => part.split("ʼ").map((piece, index) => (index === 0 ? capitalize(piece) : piece.toLocaleLowerCase("uk"))).join("ʼ"))
    .join("-");
  if (cleanSurname.replace(/[ʼ-]/g, "").length < 2) return { ok: false, error: NAME_FORMAT_HINT };
  const initials = `${first.toLocaleUpperCase("uk")}.${second.toLocaleUpperCase("uk")}.`;
  return { ok: true, name: `${cleanSurname} ${initials}` };
}

// Same person when the surname matches and the initials agree as far as both
// go: "Леванда Лариса Іванівна", "Леванда Л. І." and "Леванда Л.І." are one
// person, "Терешкович М.О." and "Терешкович О.В." are two.
export function samePerson(left, right) {
  const a = staffNameKey(left);
  const b = staffNameKey(right);
  if (!a || !b || a.surname !== b.surname) return false;
  const ai = a.initials.slice(0, 2);
  const bi = b.initials.slice(0, 2);
  if (!ai || !bi) return true;
  return ai.startsWith(bi) || bi.startsWith(ai);
}

// The active account that already belongs to this person, by its own name or
// by the staff entry it is linked to.
export function findSamePersonAccount(name, users, exceptUserId = null) {
  return users.find((user) => (
    user.id !== exceptUserId
    && user.status === "active"
    && (samePerson(name, user.name) || (user.staff_name && samePerson(name, user.staff_name)))
  )) || null;
}

export async function findActiveUserWithSameName(db, name, exceptUserId = null) {
  const [rows] = await db.query(
    `SELECT id, name, email, status, staff_name FROM users WHERE status = 'active'`,
  );
  return findSamePersonAccount(name, rows, exceptUserId);
}
