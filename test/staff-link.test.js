import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import {
  autoLinkUsers,
  describeUserLinks,
  findActiveUserForStaff,
  loadStaffRows,
  maskEmail,
  matchStaff,
  parseStaffKey,
  roleForStaff,
  setUserStaffLink,
  staffKey,
  staffNameKey,
  syncStaffLinks,
} from "../server/staff-link.js";

const STAFF = [
  { type: "team", name: "Конік Б.М." },
  { type: "team", name: "Опанасенко О.В." },
  { type: "team", name: "Мамедова А.С." },
  { type: "anesthesiologists", name: "Леванда Л.І." },
  { type: "anesthesiologists", name: "Ставицька О.П." },
  { type: "anesthesiologists", name: "Ткаліч В.М." },
  { type: "anesthesiologists", name: "Гриців І.В." },
  { type: "team", name: "Гриців О.В." },
];

test("name keys ignore initials format, dots and Latin lookalikes", () => {
  assert.deepEqual(staffNameKey("Леванда Лариса Іванівна"), { surname: "леванда", initials: "лі" });
  assert.deepEqual(staffNameKey("Леванда Л. І."), { surname: "леванда", initials: "лі" });
  assert.deepEqual(staffNameKey("Cтавицька Ольга"), { surname: "ставицька", initials: "о" });
  assert.deepEqual(staffNameKey("Конікʼ Б.М."), { surname: "конік", initials: "бм" });
  assert.equal(staffNameKey("  . "), null);
  assert.equal(staffNameKey(null), null);
});

test("matchStaff finds one person or nobody", () => {
  assert.equal(matchStaff("Леванда Лариса Іванівна", STAFF).name, "Леванда Л.І.");
  assert.equal(matchStaff("Cтавицька Ольга Петрівна", STAFF).name, "Ставицька О.П.");
  assert.equal(matchStaff("Опанасенко", STAFF).name, "Опанасенко О.В.");
  assert.equal(matchStaff("Конік Б. М.", STAFF).type, "team");
  assert.equal(matchStaff("Гриців Іван", STAFF).type, "anesthesiologists");
  assert.equal(matchStaff("Гриців", STAFF), null, "two people share the surname");
  assert.equal(matchStaff("Vikror Tkalych", STAFF), null);
  assert.equal(matchStaff("Мамєдова А.С.", STAFF), null);
  assert.equal(matchStaff("", STAFF), null);
  const twins = [{ type: "team", name: "Конік Б.М." }, { type: "anesthesiologists", name: "Конік Б.М." }];
  assert.equal(matchStaff("Конік Б.М.", twins), null);
});

test("role follows the list unless the account is an admin", () => {
  assert.equal(roleForStaff("doctor", "anesthesiologists"), "anesthesiologist");
  assert.equal(roleForStaff("anesthesiologist", "team"), "doctor");
  assert.equal(roleForStaff("admin", "anesthesiologists"), "admin");
  assert.equal(roleForStaff("subadmin", "team"), "subadmin");
  assert.equal(roleForStaff("anesthesiologist", null), "anesthesiologist");
  assert.equal(roleForStaff(undefined, undefined), "doctor");
});

test("staff keys and masked emails", () => {
  assert.equal(staffKey("team", "Конік Б.М."), "team:Конік Б.М.");
  assert.deepEqual(parseStaffKey("anesthesiologists:Ткаліч В.М."), { type: "anesthesiologists", name: "Ткаліч В.М." });
  assert.equal(parseStaffKey("boss:X"), null);
  assert.equal(parseStaffKey("team:  "), null);
  assert.equal(parseStaffKey("nocolon"), null);
  assert.equal(parseStaffKey(undefined), null);
  assert.equal(maskEmail("levanda@example.com"), "le***@example.com");
  assert.equal(maskEmail("plain"), "pl***");
  assert.equal(maskEmail(""), "");
});

// A tiny in-memory stand-in for the users/staff/sessions tables.
function fakeDb({ users = [], staff = STAFF, seen = {} } = {}) {
  const state = { users: users.map((user) => ({ ...user })), staff, calls: [] };
  state.query = async (sql, params = {}) => {
    state.calls.push({ sql, params });
    if (/FROM staff/.test(sql)) return [state.staff.map((row) => ({ ...row }))];
    if (/FROM users u/.test(sql)) {
      const rows = [...state.users].sort((a, b) => {
        if ((a.status === "active") !== (b.status === "active")) return a.status === "active" ? -1 : 1;
        return (seen[b.id] || 0) - (seen[a.id] || 0);
      });
      return [rows.map((row) => ({ ...row }))];
    }
    if (/SELECT id, name, email FROM users/.test(sql)) {
      return [state.users.filter((user) => user.staff_type === params.type && user.staff_name === params.name
        && user.status === "active" && (params.except == null || user.id !== params.except))];
    }
    if (/UPDATE users SET staff_type = :type, staff_name = :name, role = :role/.test(sql)) {
      const user = state.users.find((item) => item.id === params.id);
      Object.assign(user, { staff_type: params.type, staff_name: params.name, role: params.role });
      return [{}];
    }
    if (/SET staff_name = :to/.test(sql)) {
      for (const user of state.users) {
        if (user.staff_type === params.type && user.staff_name === params.from) user.staff_name = params.to;
      }
      return [{}];
    }
    if (/NOT IN/.test(sql)) {
      for (const user of state.users) {
        if (user.staff_type === params.type && !params.names.includes(user.staff_name)) {
          user.staff_type = null;
          user.staff_name = null;
        }
      }
      return [{}];
    }
    if (/SET staff_type = NULL, staff_name = NULL WHERE staff_type = :type/.test(sql)) {
      for (const user of state.users) {
        if (user.staff_type === params.type) {
          user.staff_type = null;
          user.staff_name = null;
        }
      }
      return [{}];
    }
    throw new Error(`unexpected query: ${sql}`);
  };
  return state;
}

test("autoLinkUsers links unique matches and leaves the rest to the admin", async () => {
  const db = fakeDb({
    users: [
      { id: "old", name: "Леванда Л. І.", role: "anesthesiologist", status: "active" },
      { id: "new", name: "Леванда Лариса Іванівна", role: "doctor", status: "active" },
      { id: "tk", name: "Vikror Tkalych", role: "doctor", status: "active" },
      { id: "st", name: "Cтавицька Ольга", role: "doctor", status: "active" },
      { id: "kon", name: "Конік Б. М.", role: "doctor", status: "disabled" },
      { id: "adm", name: "Опанасенко", role: "admin", status: "active" },
      { id: "keep", name: "Мамедова А.С.", role: "anesthesiologist", status: "active" },
      { id: "linked", name: "Гриців І.", role: "anesthesiologist", status: "active",
        staff_type: "anesthesiologists", staff_name: "Гриців І.В." },
    ],
    seen: { new: 2, old: 1 },
  });
  const linked = await autoLinkUsers(db);
  const byId = Object.fromEntries(db.users.map((user) => [user.id, user]));
  assert.equal(byId.new.staff_name, "Леванда Л.І.");
  assert.equal(byId.new.role, "anesthesiologist");
  assert.equal(byId.old.staff_name, undefined, "the second account for the same person stays unlinked");
  assert.equal(byId.st.role, "anesthesiologist");
  assert.equal(byId.tk.staff_type, undefined);
  assert.equal(byId.kon.staff_type, undefined, "disabled accounts are skipped");
  assert.equal(byId.adm.role, "admin");
  assert.equal(byId.adm.staff_name, "Опанасенко О.В.");
  assert.equal(byId.keep.staff_type, undefined, "an anesthesiologist is never demoted on a name guess");
  assert.equal(linked.length, 3);
});

test("syncStaffLinks follows renames and unlinks removed people", async () => {
  const db = fakeDb({
    users: [
      { id: "a", staff_type: "anesthesiologists", staff_name: "Ткаліч В.М." },
      { id: "b", staff_type: "team", staff_name: "Конік Б.М." },
      { id: "c", staff_type: "anesthesiologists", staff_name: "Леванда Л.І." },
    ],
  });
  await syncStaffLinks(db, {
    renames: [
      { type: "anesthesiologists", from: "Ткаліч В.М.", to: "Ткаліч Віктор М." },
      { type: "boss", from: "x", to: "y" },
      { type: "team", from: "same", to: "same" },
      null,
    ],
    team: [],
    anesthesiologists: ["Ткаліч Віктор М."],
  });
  const byId = Object.fromEntries(db.users.map((user) => [user.id, user]));
  assert.equal(byId.a.staff_name, "Ткаліч Віктор М.");
  assert.equal(byId.b.staff_type, null);
  assert.equal(byId.c.staff_type, null);
  await syncStaffLinks(db, {});
});

test("db helpers read staff, find owners and set links", async () => {
  const db = fakeDb({
    users: [{ id: "a", role: "doctor", status: "active", staff_type: "team", staff_name: "Конік Б.М.", email: "k@x.ua" }],
  });
  assert.equal((await loadStaffRows(db)).length, STAFF.length);
  assert.equal((await findActiveUserForStaff(db, "team", "Конік Б.М.")).id, "a");
  assert.equal(await findActiveUserForStaff(db, "team", "Конік Б.М.", "a"), null);
  const role = await setUserStaffLink(db, db.users[0], { type: "anesthesiologists", name: "Ткаліч В.М." });
  assert.equal(role, "anesthesiologist");
  assert.equal(await setUserStaffLink(db, db.users[0], null), "anesthesiologist");
  assert.equal(db.users[0].staff_type, null);
});

test("describeUserLinks shows links, suggestions and duplicates", () => {
  const users = [
    { id: "old", name: "Леванда Л. І.", status: "active", staffType: "anesthesiologists", staffName: "Леванда Л.І." },
    { id: "new", name: "Леванда Лариса Іванівна", status: "active", staffType: null },
    { id: "tk", name: "Vikror Tkalych", status: "active", staffType: null },
    { id: "off", name: "Леванда Л.", status: "disabled", staffType: null },
  ];
  const [old, fresh, tk, off] = describeUserLinks(users, STAFF);
  assert.equal(old.staffKey, "anesthesiologists:Леванда Л.І.");
  assert.deepEqual(old.duplicateOf, []);
  assert.equal(fresh.suggestedStaff.key, "anesthesiologists:Леванда Л.І.");
  assert.deepEqual(fresh.duplicateOf, ["old"]);
  assert.equal(tk.suggestedStaff, null);
  assert.deepEqual(tk.duplicateOf, []);
  assert.deepEqual(off.duplicateOf, []);
});

test("registration and admin screens use the staff link", () => {
  const server = fs.readFileSync(new URL("../server/index.js", import.meta.url), "utf8");
  const app = fs.readFileSync(new URL("../app.js", import.meta.url), "utf8");
  const html = fs.readFileSync(new URL("../index.html", import.meta.url), "utf8");
  assert.match(server, /staffLinkForNewAccount\(name\)/);
  assert.match(server, /syncStaffLinks\(connection/);
  assert.match(server, /describeUserLinks\(await listUsers\(pool\)/);
  assert.match(html, /id="userStaff"/);
  assert.match(app, /payload\.staffKey = \$\("#userStaff"\)\.value/);
  assert.match(app, /staffRenames\.push/);
});
