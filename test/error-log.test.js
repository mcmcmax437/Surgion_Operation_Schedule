import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import express from "express";
import {
  errorJournalMiddleware,
  installAsyncErrorRouting,
  installProcessErrorJournal,
  purgeOldErrors,
  recordError,
  shouldRecordResponse,
  wrapAsyncHandler,
} from "../server/error-log.js";

function fakePool({ fail = false } = {}) {
  const calls = [];
  return {
    calls,
    async query(sql, params) {
      calls.push({ sql, params });
      if (fail) throw new Error("db down");
      return [[]];
    },
  };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 20));

async function withServer(app, run) {
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  try {
    await run(`http://127.0.0.1:${server.address().port}`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test("records which responses belong in the journal", () => {
  assert.equal(shouldRecordResponse("GET", "/api/operations", 500), true);
  assert.equal(shouldRecordResponse("PUT", "/api/operations/OP-1", 403), true);
  assert.equal(shouldRecordResponse("PUT", "/api/operations/OP-1", 409), true);
  assert.equal(shouldRecordResponse("GET", "/api/operations", 404), false);
  assert.equal(shouldRecordResponse("POST", "/api/login", 401), false);
  assert.equal(shouldRecordResponse("PUT", "/api/x", 200), false);
  assert.equal(shouldRecordResponse("PUT", "/index.html", 500), false);
  assert.equal(shouldRecordResponse(undefined, undefined, 500), false);
});

test("wrapAsyncHandler leaves error handlers and wrapped handlers alone", () => {
  const errorHandler = (_e, _q, _s, _n) => {};
  assert.equal(wrapAsyncHandler(errorHandler), errorHandler);
  assert.equal(wrapAsyncHandler("x"), "x");
  const wrapped = wrapAsyncHandler(() => {});
  assert.equal(wrapAsyncHandler(wrapped), wrapped);
  const router = express.Router();
  assert.equal(wrapAsyncHandler(router), router);
});

test("wrapAsyncHandler sends sync throws and rejections to next", async () => {
  const seen = [];
  const next = (error) => seen.push(error.message);
  wrapAsyncHandler(() => { throw new Error("sync"); })({}, {}, next);
  wrapAsyncHandler(async () => { throw new Error("async"); })({}, {}, next);
  await tick();
  assert.deepEqual(seen, ["sync", "async"]);
});

test("recordError stores the entry and clips long text", async () => {
  const pool = fakePool();
  await recordError(pool, {
    method: "PUT",
    path: "/api/operations/OP-1",
    status: 403,
    message: "x".repeat(3000),
    user: { id: "u1", name: "Іван", email: "a@b.c", role: "anesthesiologist" },
  });
  const params = pool.calls[0].params;
  assert.equal(params.status, 403);
  assert.equal(params.user_role, "anesthesiologist");
  assert.equal(params.message.length, 2000);
  assert.equal(params.level, "error");

  await recordError(pool, { status: Number.NaN });
  assert.equal(pool.calls[1].params.status, null);
  assert.equal(pool.calls[1].params.message, "Невідома помилка");
  assert.equal(pool.calls[1].params.user_id, null);
});

test("recordError never throws when the database fails", async () => {
  const original = console.error;
  console.error = () => {};
  try {
    await recordError(fakePool({ fail: true }), { message: "boom" });
    await purgeOldErrors(fakePool({ fail: true }));
  } finally {
    console.error = original;
  }
});

test("purgeOldErrors deletes by cutoff date", async () => {
  const pool = fakePool();
  await purgeOldErrors(pool, 30);
  assert.match(pool.calls[0].sql, /DELETE FROM error_logs/);
  assert.ok(pool.calls[0].params.cutoff instanceof Date);
});

test("async route errors reach the error handler and land in the journal", async () => {
  const pool = fakePool();
  const app = installAsyncErrorRouting(express());
  assert.equal(app.get("env"), app.settings.env);
  app.use(errorJournalMiddleware(pool));
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = { id: "u1", name: "Анест", role: "anesthesiologist" };
    next();
  });
  app.put("/api/operations/:id", async () => {
    throw new Error("DB write failed");
  });
  app.put("/api/forbidden", [async (_req, res) => res.status(403).json({ error: "Спочатку задайте новий пароль." })]);
  app.get("/api/ok", (_req, res) => res.json({ ok: true }));
  app.use((error, _req, res, _next) => {
    res.locals.errorStack = error.stack;
    res.status(500).json({ error: error.message });
  });

  await withServer(app, async (base) => {
    const failed = await fetch(`${base}/api/operations/OP-7?x=1`, { method: "PUT" });
    assert.equal(failed.status, 500);
    const forbidden = await fetch(`${base}/api/forbidden`, { method: "PUT" });
    assert.equal(forbidden.status, 403);
    const ok = await fetch(`${base}/api/ok`);
    assert.equal(ok.status, 200);
  });
  await tick();

  assert.equal(pool.calls.length, 2);
  const [first, second] = pool.calls.map((call) => call.params);
  assert.equal(first.path, "/api/operations/OP-7");
  assert.equal(first.status, 500);
  assert.equal(first.message, "DB write failed");
  assert.match(first.stack, /DB write failed/);
  assert.equal(first.user_role, "anesthesiologist");
  assert.equal(second.level, "warning");
  assert.equal(second.message, "Спочатку задайте новий пароль.");
});

test("process-level errors are journaled", async () => {
  const pool = fakePool();
  const before = {
    rejection: process.listeners("unhandledRejection"),
    exception: process.listeners("uncaughtException"),
  };
  const originalExit = process.exit;
  const originalError = console.error;
  const exits = [];
  process.exit = (code) => exits.push(code);
  console.error = () => {};
  try {
    installProcessErrorJournal(pool);
    const rejection = process.listeners("unhandledRejection").find((fn) => !before.rejection.includes(fn));
    const exception = process.listeners("uncaughtException").find((fn) => !before.exception.includes(fn));
    rejection(new Error("lost promise"));
    rejection("plain reason");
    exception(new Error("crash"));
    await tick();
    assert.deepEqual(exits, [1]);
    assert.match(pool.calls[0].params.message, /lost promise/);
    assert.match(pool.calls[1].params.message, /plain reason/);
    assert.equal(pool.calls[2].params.level, "critical");
    process.removeListener("unhandledRejection", rejection);
    process.removeListener("uncaughtException", exception);
  } finally {
    process.exit = originalExit;
    console.error = originalError;
  }
});

test("the logs tab shows the server error journal", () => {
  const app = fs.readFileSync(new URL("../app.js", import.meta.url), "utf8");
  const html = fs.readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const server = fs.readFileSync(new URL("../server/index.js", import.meta.url), "utf8");
  assert.match(html, /id="errorLogsBody"/);
  assert.match(app, /api\("\/logs\/errors/);
  assert.match(server, /installAsyncErrorRouting\(express\(\)\)/);
  assert.match(server, /app\.get\("\/api\/logs\/errors", auth, requireLogsAccess/);
});
