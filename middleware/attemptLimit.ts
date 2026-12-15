import type { Request, RequestHandler } from "express";

export function attemptLimit(limit: number, windowMs: number, key = (req: Request) => req.ip || "unknown"): RequestHandler {
  const attempts = new Map<string, { count: number; expires: number }>();
  let cleanupAt = 0;
  return (req, res, next) => {
    const now = Date.now();
    if (cleanupAt <= now) {
      for (const [id, record] of attempts) if (record.expires <= now) attempts.delete(id);
      cleanupAt = now + windowMs;
    }
    const id = key(req);
    const record = attempts.get(id);
    if (!record || record.expires <= now) attempts.set(id, { count: 1, expires: now + windowMs });
    else if (record.count >= limit) {
      res.set("Retry-After", String(Math.ceil((record.expires - now) / 1000))).status(429).json({ error: "محاولات كثيرة، أعد المحاولة لاحقاً" });
      return;
    } else record.count++;
    next();
  };
}
