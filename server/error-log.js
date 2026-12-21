// Server error journal: every failed API request (5xx, and 4xx on writes)
// and every crash-level error is stored in error_logs so admins can read it
// in the "Журнал" tab instead of asking for pm2 logs.

const ROUTE_METHODS = ["get", "post", "put", "patch", "delete", "all", "use"];
const SKIP_STATUSES = new Set([401]);

function clip(value, max) {
  if (value == null) return null;
  const text = String(value);
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

// Express 4 does not catch rejected promises from async handlers: the request
// hangs and Node treats it as an unhandled rejection. Route them to next(err).
export function wrapAsyncHandler(fn) {
  if (typeof fn !== "function" || fn.length >= 4 || fn.__asyncWrapped) return fn;
  if (typeof fn.handle === "function") return fn; // routers and sub-apps
  const wrapped = function asyncWrapped(req, res, next) {
    let result;
    try {
      result = fn.call(this, req, res, next);
    } catch (error) {
      next(error);
      return undefined;
    }
    if (result && typeof result.catch === "function") result.catch(next);
    return result;
  };
  wrapped.__asyncWrapped = true;
  return wrapped;
}

export function installAsyncErrorRouting(app) {
  for (const method of ROUTE_METHODS) {
    const original = app[method].bind(app);
    app[method] = (...args) => {
      // app.get("setting") is the settings getter, not a route.
      if (method === "get" && args.length === 1 && typeof args[0] === "string") {
        return original(...args);
      }
      return original(...args.map((arg) => (Array.isArray(arg) ? arg.map(wrapAsyncHandler) : wrapAsyncHandler(arg))));
    };
  }
  return app;
}

export function shouldRecordResponse(method, path, status) {
  if (!String(path || "").startsWith("/api")) return false;
  if (SKIP_STATUSES.has(status)) return false;
  if (status >= 500) return true;
  return status >= 400 && String(method || "").toUpperCase() !== "GET";
}

export async function recordError(pool, entry) {
  try {
    await pool.query(
      `INSERT INTO error_logs
        (level, method, path, status, message, stack, user_id, user_name, user_email, user_role,
         ip, user_agent, created_at)
       VALUES
        (:level, :method, :path, :status, :message, :stack, :user_id, :user_name, :user_email, :user_role,
         :ip, :user_agent, :created_at)`,
      {
        level: clip(entry.level || "error", 16),
        method: clip(entry.method, 10),
        path: clip(entry.path, 512),
        status: Number.isFinite(entry.status) ? entry.status : null,
        message: clip(entry.message || "Невідома помилка", 2000),
        stack: clip(entry.stack, 8000),
        user_id: entry.user?.id || null,
        user_name: clip(entry.user?.name, 255),
        user_email: clip(entry.user?.email, 255),
        user_role: clip(entry.user?.role, 32),
        ip: clip(entry.ip, 64),
        user_agent: clip(entry.userAgent, 512),
        created_at: new Date(),
      },
    );
  } catch (error) {
    console.error("error log write failed:", error?.message || error);
  }
}

// Records failed responses once the response is sent. The JSON error text the
// user saw is kept, and the stack when the error handler stored one.
export function errorJournalMiddleware(pool) {
  return (req, res, next) => {
    const originalJson = res.json.bind(res);
    res.json = (body) => {
      if (body && typeof body === "object" && body.error) res.locals.errorMessage = String(body.error);
      return originalJson(body);
    };
    res.on("finish", () => {
      const path = req.originalUrl || req.url || "";
      if (!shouldRecordResponse(req.method, path, res.statusCode)) return;
      recordError(pool, {
        level: res.statusCode >= 500 ? "error" : "warning",
        method: req.method,
        path: path.split("?")[0],
        status: res.statusCode,
        message: res.locals.errorMessage || res.statusMessage,
        stack: res.locals.errorStack || null,
        user: req.user,
        ip: req.clientIp,
        userAgent: req.headers["user-agent"],
      });
    });
    next();
  };
}

export function installProcessErrorJournal(pool) {
  process.on("unhandledRejection", (reason) => {
    console.error("Unhandled rejection:", reason);
    recordError(pool, {
      level: "critical",
      message: `Unhandled rejection: ${reason?.message || reason}`,
      stack: reason?.stack,
    });
  });
  process.on("uncaughtException", (error) => {
    console.error("Uncaught exception:", error);
    const done = () => process.exit(1);
    const timer = setTimeout(done, 2000);
    recordError(pool, {
      level: "critical",
      message: `Uncaught exception: ${error?.message || error}`,
      stack: error?.stack,
    }).finally(() => {
      clearTimeout(timer);
      done();
    });
  });
}

export async function purgeOldErrors(pool, days = 90) {
  try {
    await pool.query(
      `DELETE FROM error_logs WHERE created_at < :cutoff`,
      { cutoff: new Date(Date.now() - days * 24 * 60 * 60 * 1000) },
    );
  } catch (error) {
    console.error("error log purge failed:", error?.message || error);
  }
}
