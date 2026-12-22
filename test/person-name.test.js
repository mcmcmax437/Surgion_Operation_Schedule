import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import {
  NAME_FORMAT_HINT,
  NAME_LATIN_ERROR,
  NAME_LETTERS_ERROR,
  findActiveUserWithSameName,
  findSamePersonAccount,
  parseShortName,
  samePerson,
} from "../server/person-name.js";

test("short names are normalized to «Прізвище І.Б.»", () => {
  assert.deepEqual(parseShortName("Шевченко Т.Г."), { ok: true, name: "Шевченко Т.Г." });
  assert.equal(parseShortName("  шевченко   т. г. ").name, "Шевченко Т.Г.");
  assert.equal(parseShortName("ШЕВЧЕНКО ТГ").name, "Шевченко Т.Г.");
  assert.equal(parseShortName("Іващенко В.Є.").name, "Іващенко В.Є.");
  assert.equal(parseShortName("дем'яненко ї.ґ.").name, "Демʼяненко Ї.Ґ.");
  assert.equal(parseShortName("петренко-ковальська о.в.").name, "Петренко-Ковальська О.В.");
});

test("full names, one initial and empty input are refused with the format hint", () => {
  for (const input of ["", null, "Леванда Лариса Іванівна", "Леванда Л.", "Леванда", "Л Л.І.", "Леванда Л.І.В."]) {
    assert.deepEqual(parseShortName(input), { ok: false, error: NAME_FORMAT_HINT }, String(input));
  }
});

test("Latin letters are refused, also a single lookalike", () => {
  assert.equal(parseShortName("Vikror Tkalych").error, NAME_LATIN_ERROR);
  assert.equal(parseShortName("Cтавицька Я.С.").error, NAME_LATIN_ERROR);
  assert.equal(parseShortName("Ставицька Я.C.").error, NAME_LATIN_ERROR);
});

test("digits and non-Ukrainian Cyrillic are refused", () => {
  assert.equal(parseShortName("Ставицька Я.С.1").error, NAME_LETTERS_ERROR);
  assert.equal(parseShortName("Мамэдова К.Ш.").error, NAME_LETTERS_ERROR);
  assert.equal(parseShortName("Пёдоров К.Ш.").error, NAME_LETTERS_ERROR);
  assert.equal(parseShortName("Иванов Ы.Ш.").error, NAME_LETTERS_ERROR);
});

test("same person: surname and initials, whatever the spelling of the rest", () => {
  assert.equal(samePerson("Леванда Л.І.", "Леванда Лариса Іванівна"), true);
  assert.equal(samePerson("Леванда Л.І.", "Леванда Л. І."), true);
  assert.equal(samePerson("Опанасенко М.С.", "Опанасенко Микола"), true);
  assert.equal(samePerson("Конік Б.М.", "Конік"), true);
  assert.equal(samePerson("Терешкович М.О.", "Терешкович О.В."), false);
  assert.equal(samePerson("Ставицька Я.С.", "Cтавицька Яна Сергіївна"), true);
  assert.equal(samePerson("Коник Б.М.", "Конік Б.М."), false);
  assert.equal(samePerson("", "Конік Б.М."), false);
});

const USERS = [
  { id: "1", name: "Леванда Л. І.", status: "disabled", staff_name: null, email: "a@x" },
  { id: "2", name: "Леванда Лариса Іванівна", status: "active", staff_name: "Леванда Л.І.", email: "b@x" },
  { id: "3", name: "Vikror Tkalych", status: "active", staff_name: "Ткаліч В.М.", email: "c@x" },
  { id: "4", name: "Терешкович О.В.", status: "active", staff_name: null, email: "d@x" },
];

test("finds the active account of the same person, by name or staff link", () => {
  assert.equal(findSamePersonAccount("Леванда Л.І.", USERS)?.id, "2");
  assert.equal(findSamePersonAccount("Ткаліч В.М.", USERS)?.id, "3");
  assert.equal(findSamePersonAccount("Терешкович М.О.", USERS), null);
  assert.equal(findSamePersonAccount("Леванда Л.І.", USERS, "2"), null);
  assert.equal(findSamePersonAccount("Хмель О.В.", USERS), null);
});

test("reads only active users from the database", async () => {
  const queries = [];
  const db = {
    async query(sql) {
      queries.push(sql);
      return [USERS.filter((user) => user.status === "active")];
    },
  };
  assert.equal((await findActiveUserWithSameName(db, "Леванда Л.І."))?.id, "2");
  assert.equal(await findActiveUserWithSameName(db, "Леванда Л.І.", "2"), null);
  assert.match(queries[0], /status = 'active'/);
});

test("register and admin edit use the name rules; the form mirrors them", () => {
  const server = fs.readFileSync(new URL("../server/index.js", import.meta.url), "utf8");
  const register = server.slice(server.indexOf('app.post("/api/register"'), server.indexOf('app.post("/api/login"'));
  assert.match(register, /parseShortName\(req\.body\?\.name\)/);
  assert.ok(register.indexOf("findActiveUserWithSameName") < register.indexOf("createUser("));
  const adminEdit = server.slice(server.indexOf('app.put("/api/users/:id"'));
  assert.match(adminEdit, /parseShortName\(name\)/);
  assert.match(adminEdit, /Не можна розблокувати/);
  const login = fs.readFileSync(new URL("../login.js", import.meta.url), "utf8");
  assert.match(login, /checkShortName/);
  const page = fs.readFileSync(new URL("../login.html", import.meta.url), "utf8");
  assert.match(page, /placeholder="Шевченко Т\.Г\."/);
});
