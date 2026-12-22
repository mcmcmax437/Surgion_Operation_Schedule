// Links user accounts to people in the staff list (surgeons and anesthesiologists).
// A link is stored on the user as (staff_type, staff_name), because the staff
// table is rewritten on every save and its ids do not survive.

export const STAFF_TYPES = ["team", "anesthesiologists"];

// Latin letters that look like Cyrillic ones: "Cтавицька" typed with a Latin C.
const LOOKALIKES = {
  a: "а", b: "в", c: "с", e: "е", h: "н", i: "і", k: "к", m: "м",
  o: "о", p: "р", t: "т", x: "х", y: "у",
};

function normalizeLetters(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[abcehikmoptxy]/g, (ch) => LOOKALIKES[ch])
    .replace(/ё/g, "е")
    .replace(/[ʼ'’`]/g, "");
}

// "Леванда Лариса Іванівна" and "Леванда Л. І." both become
// { surname: "леванда", initials: "лі" }.
export function staffNameKey(name) {
  const parts = normalizeLetters(name)
    .split(/[\s.]+/)
    .map((part) => part.replace(/[^a-zа-яіїєґ-]/g, ""))
    .filter(Boolean);
  if (!parts.length) return null;
  const [surname, ...rest] = parts;
  return { surname, initials: rest.map((part) => part[0]).join("") };
}

function keysMatch(left, right) {
  if (!left || !right || left.surname !== right.surname) return false;
  if (!left.initials || !right.initials) return true;
  return left.initials.startsWith(right.initials) || right.initials.startsWith(left.initials);
}

export function staffKey(type, name) {
  return `${type}:${name}`;
}

export function parseStaffKey(value) {
  const text = String(value || "");
  const index = text.indexOf(":");
  if (index < 0) return null;
  const type = text.slice(0, index);
  const name = text.slice(index + 1).trim();
  if (!STAFF_TYPES.includes(type) || !name) return null;
  return { type, name };
}

// The single staff entry this typed name points to, or null when none or
// several match (two "Конік" would be ambiguous without initials).
export function matchStaff(name, staffRows) {
  const key = staffNameKey(name);
  if (!key) return null;
  const exact = staffRows.filter((row) => {
    const other = staffNameKey(row.name);
    return other && other.surname === key.surname && other.initials === key.initials;
  });
  if (exact.length === 1) return exact[0];
  if (exact.length > 1) return null;
  const loose = staffRows.filter((row) => keysMatch(key, staffNameKey(row.name)));
  return loose.length === 1 ? loose[0] : null;
}

// Admin and Sub-Admin keep their role; everyone else gets the role of the
// list they are in.
export function roleForStaff(currentRole, staffType) {
  if (currentRole === "admin" || currentRole === "subadmin") return currentRole;
  if (staffType === "anesthesiologists") return "anesthesiologist";
  if (staffType === "team") return "doctor";
  return currentRole || "doctor";
}

export function maskEmail(email) {
  const text = String(email || "");
  const [local, domain] = text.split("@");
  if (!domain) return text ? `${text.slice(0, 2)}***` : "";
  return `${local.slice(0, 2)}***@${domain}`;
}

export async function loadStaffRows(db) {
  const [rows] = await db.query(
    `SELECT type, name FROM staff ORDER BY type ASC, sort_order ASC, id ASC`,
  );
  return rows.map((row) => ({ type: row.type, name: row.name }));
}

export async function findActiveUserForStaff(db, type, name, exceptUserId = null) {
  const [rows] = await db.query(
    `SELECT id, name, email FROM users
     WHERE staff_type = :type AND staff_name = :name AND status = 'active'
       AND (:except IS NULL OR id <> :except)
     LIMIT 1`,
    { type, name, except: exceptUserId },
  );
  return rows[0] || null;
}

// An active account whose name is the same person: same surname and
// initials that do not contradict ("Конік Б.М." vs "Конік Борис Миколайович").
export async function findActiveUserByName(db, name, exceptUserId = null) {
  const key = staffNameKey(name);
  if (!key) return null;
  const [rows] = await db.query(
    `SELECT id, name, email FROM users WHERE status = 'active'`,
  );
  return rows.find((row) => row.id !== exceptUserId && keysMatch(key, staffNameKey(row.name))) || null;
}

export async function setUserStaffLink(db, user, link) {
  const role = link ? roleForStaff(user.role, link.type) : user.role;
  await db.query(
    `UPDATE users SET staff_type = :type, staff_name = :name, role = :role, updated_at = :now
     WHERE id = :id`,
    { id: user.id, type: link?.type || null, name: link?.name || null, role, now: new Date() },
  );
  return role;
}

// One-time link of existing accounts by name. Accounts that match nobody,
// several people, or a person already linked to another account stay unlinked
// for the admin to resolve.
export async function autoLinkUsers(db) {
  const staffRows = await loadStaffRows(db);
  const [users] = await db.query(
    `SELECT u.id, u.name, u.role, u.status, u.staff_type, u.staff_name
     FROM users u
     LEFT JOIN (SELECT user_id, MAX(last_seen_at) AS seen FROM sessions GROUP BY user_id) s
       ON s.user_id = u.id
     ORDER BY u.status = 'active' DESC, s.seen IS NULL, s.seen DESC, u.created_at DESC`,
  );
  const taken = new Set(
    users.filter((user) => user.staff_type && user.status === "active")
      .map((user) => staffKey(user.staff_type, user.staff_name)),
  );
  const linked = [];
  for (const user of users) {
    if (user.staff_type || user.status !== "active") continue;
    const match = matchStaff(user.name, staffRows);
    if (!match || taken.has(staffKey(match.type, match.name))) continue;
    // Never take the anesthesiologist role away on a name guess.
    if (user.role === "anesthesiologist" && match.type !== "anesthesiologists") continue;
    taken.add(staffKey(match.type, match.name));
    const role = await setUserStaffLink(db, user, match);
    linked.push({ userId: user.id, type: match.type, name: match.name, role });
  }
  return linked;
}

// Keeps links in step with the staff list: renamed people follow the rename,
// removed people leave their accounts unlinked (the role is kept).
export async function syncStaffLinks(db, { renames = [], team = [], anesthesiologists = [] }) {
  for (const rename of renames) {
    if (!STAFF_TYPES.includes(rename?.type)) continue;
    const from = String(rename.from || "").trim();
    const to = String(rename.to || "").trim();
    if (!from || !to || from === to) continue;
    await db.query(
      `UPDATE users SET staff_name = :to WHERE staff_type = :type AND staff_name = :from`,
      { type: rename.type, from, to },
    );
  }
  const names = { team, anesthesiologists };
  for (const type of STAFF_TYPES) {
    const list = names[type];
    if (!list.length) {
      await db.query(
        `UPDATE users SET staff_type = NULL, staff_name = NULL WHERE staff_type = :type`,
        { type },
      );
      continue;
    }
    await db.query(
      `UPDATE users SET staff_type = NULL, staff_name = NULL
       WHERE staff_type = :type AND staff_name NOT IN (:names)`,
      { type, names: list },
    );
  }
}

// What the admin sees per account: its link, a suggested person when
// unlinked, and whether another active account claims the same person.
export function describeUserLinks(users, staffRows) {
  const owners = new Map();
  for (const user of users) {
    if (user.status !== "active" || !user.staffType) continue;
    const key = staffKey(user.staffType, user.staffName);
    owners.set(key, [...(owners.get(key) || []), user.id]);
  }
  return users.map((user) => {
    const linkKey = user.staffType ? staffKey(user.staffType, user.staffName) : null;
    const suggestion = linkKey ? null : matchStaff(user.name, staffRows);
    const suggestionKey = suggestion ? staffKey(suggestion.type, suggestion.name) : null;
    const others = (owners.get(linkKey || suggestionKey) || []).filter((id) => id !== user.id);
    return {
      ...user,
      staffKey: linkKey,
      suggestedStaff: suggestion ? { ...suggestion, key: suggestionKey } : null,
      duplicateOf: user.status === "active" ? others : [],
    };
  });
}
