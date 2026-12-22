import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { formatAccountName } from "../server/name-format.js";
import { findActiveUserByName } from "../server/staff-link.js";

test("names are stored as «Прізвище І.Б.»", () => {
  assert.equal(formatAccountName("Леванда Лариса Іванівна").name, "Леванда Л.І.");
  assert.equal(formatAccountName("  леванда л. і. ").name, "Леванда Л.І.");
  assert.equal(formatAccountName("Ткаліч В.М.").name, "Ткаліч В.М.");
  assert.equal(formatAccountName("Ткаліч ВМ").name, "Ткаліч В.М.");
  assert.equal(formatAccountName("Мамєдова Каріна Шабанівна").name, "Мамєдова К.Ш.");
  assert.equal(formatAccountName("Сидоренко-петренко Ольга Юріївна").name, "Сидоренко-Петренко О.Ю.");
  assert.equal(formatAccountName("Мар'янчук Іван Ігорович").name, "Марʼянчук І.І.");
});

test("Latin, missing initials and junk are refused", () => {
  assert.match(formatAccountName("Vikror Tkalych").error, /кирилицею/);
  assert.match(formatAccountName("Cтавицька О.П.").error, /кирилицею/);
  assert.match(formatAccountName("Опанасенко").error, /два ініціали/);
  assert.match(formatAccountName("Опанасенко Марія").error, /два ініціали/);
  assert.match(formatAccountName("Конік Б.М.С.").error, /два ініціали/);
  assert.match(formatAccountName("Я І.Б.").error, /прізвище повністю/);
  assert.match(formatAccountName("Шевченко Т.Г.1").error, /лише українські/);
  assert.match(formatAccountName("").error, /Прізвище І\.Б\./);
  assert.match(formatAccountName(null).error, /Прізвище І\.Б\./);
});

test("an active account with the same surname and initials blocks a new one", async () => {
  const rows = [
    { id: "a", name: "Леванда Лариса Іванівна", email: "a@x" },
    { id: "b", name: "Vikror Tkalych", email: "b@x" },
    { id: "c", name: "Опанасенко", email: "c@x" },
  ];
  const db = { query: async () => [rows] };
  assert.equal((await findActiveUserByName(db, "Леванда Л.І.")).id, "a");
  assert.equal(await findActiveUserByName(db, "Леванда Л.Б."), null);
  assert.equal((await findActiveUserByName(db, "Опанасенко М.С.")).id, "c");
  assert.equal(await findActiveUserByName(db, "Ткаліч В.М."), null);
  assert.equal(await findActiveUserByName(db, "Леванда Л.І.", "a"), null);
  assert.equal(await findActiveUserByName(db, ""), null);
});

test("registration uses the name rules on the server and in the form", () => {
  const server = fs.readFileSync(new URL("../server/index.js", import.meta.url), "utf8");
  const login = fs.readFileSync(new URL("../login.js", import.meta.url), "utf8");
  assert.match(server, /const formatted = formatAccountName\(req\.body\?\.name\)/);
  assert.match(server, /findActiveUserByName\(pool, name\)/);
  assert.match(server, /Не можна розблокувати/);
  assert.match(login, /formatAccountName\(document\.querySelector\("#registerName"\)\.value\)/);
});
