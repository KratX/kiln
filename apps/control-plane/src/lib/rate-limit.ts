export interface RateLimitResult {
  readonly allowed: boolean;
  readonly remaining: number;
  readonly retryAfterSeconds: number;
}

export interface RateLimiter {
  check(key: string, limit: number, windowSeconds: number): Promise<RateLimitResult>;
}

/**
 * Upstash Redis REST sliding-window rate limiter (strictly reserved for edge
 * rate limiting & auth — never used for warm-pool or reaper polling).
 * Falls back cleanly to an in-memory window limiter in local development.
 */
export function createRateLimiter(
  upstashUrl: string | undefined,
  upstashToken: string | undefined,
): RateLimiter {
  if (upstashUrl && upstashToken) {
    return new UpstashRateLimiter(upstashUrl.replace(/\/+$/, ''), upstashToken);
  }
  return new InMemoryRateLimiter();
}

class UpstashRateLimiter implements RateLimiter {
  constructor(
    private readonly baseUrl: string,
    private readonly token: string,
  ) {}

  async check(key: string, limit: number, windowSeconds: number): Promise<RateLimitResult> {
    const bucket = Math.floor(Date.now() / (windowSeconds * 1000));
    const redisKey = `rl:${key}:${bucket}`;
    const res = await fetch(`${this.baseUrl}/pipeline`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify([
        ['INCR', redisKey],
        ['EXPIRE', redisKey, windowSeconds],
      ]),
    });

    if (!res.ok) {
      // Fail open on transient Redis outage so local dev/demo doesn't stall completely.
      return { allowed: true, remaining: 1, retryAfterSeconds: 0 };
    }

    const data = (await res.json()) as [{ result?: number }, unknown];
    const count = Number(data[0]?.result ?? 1);
    const allowed = count <= limit;
    return {
      allowed,
      remaining: Math.max(0, limit - count),
      retryAfterSeconds: allowed ? 0 : windowSeconds,
    };
  }
}

class InMemoryRateLimiter implements RateLimiter {
  private readonly hits = new Map<string, number[]>();

  async check(key: string, limit: number, windowSeconds: number): Promise<RateLimitResult> {
    const now = Date.now();
    const cutoff = now - windowSeconds * 1000;
    const recent = (this.hits.get(key) ?? []).filter((ts) => ts > cutoff);
    if (recent.length >= limit) {
      this.hits.set(key, recent);
      const oldest = recent[0] ?? now;
      const retryAfterSeconds = Math.max(1, Math.ceil((oldest + windowSeconds * 1000 - now) / 1000));
      return { allowed: false, remaining: 0, retryAfterSeconds };
    }
    recent.push(now);
    this.hits.set(key, recent);
    return { allowed: true, remaining: limit - recent.length, retryAfterSeconds: 0 };
  }
}
