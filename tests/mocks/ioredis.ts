type Entry = { value: string; expiresAt: number | null };

type MockControls = {
  /** When set, `connect()` rejects with this error. */
  connectError: Error | null;
  /** When set, every data command rejects with this error. */
  commandError: Error | null;
};

/**
 * In-memory stand-in for ioredis used by Vitest (aliased in vitest.config.ts).
 * Data lives in a shared Map so separately constructed clients see the same keys.
 * `eval` ignores the script text and runs the rate limiter's token-bucket logic.
 */
export default class MockRedis {
  static store = new Map<string, Entry>();
  static buckets = new Map<string, { tokens: number; updated: number; expiresAt: number }>();
  static instances: MockRedis[] = [];
  static controls: MockControls = { connectError: null, commandError: null };
  static calls: Record<string, number> = {};

  static reset() {
    MockRedis.store.clear();
    MockRedis.buckets.clear();
    MockRedis.instances = [];
    MockRedis.controls = { connectError: null, commandError: null };
    MockRedis.calls = {};
  }

  readonly url: string;
  readonly options: Record<string, unknown>;

  constructor(url = "", options: Record<string, unknown> = {}) {
    this.url = url;
    this.options = options;
    MockRedis.instances.push(this);
  }

  private track(name: string) {
    MockRedis.calls[name] = (MockRedis.calls[name] ?? 0) + 1;
    if (MockRedis.controls.commandError) {
      return Promise.reject(MockRedis.controls.commandError);
    }
    return null;
  }

  private read(key: string): Entry | undefined {
    const entry = MockRedis.store.get(key);
    if (entry && entry.expiresAt !== null && entry.expiresAt <= Date.now()) {
      MockRedis.store.delete(key);
      return undefined;
    }
    return entry;
  }

  on() {
    return this;
  }

  connect() {
    MockRedis.calls.connect = (MockRedis.calls.connect ?? 0) + 1;
    if (MockRedis.controls.connectError) {
      return Promise.reject(MockRedis.controls.connectError);
    }
    return Promise.resolve();
  }

  disconnect() {
    return undefined;
  }

  ping() {
    return this.track("ping") ?? Promise.resolve("PONG");
  }

  quit() {
    return Promise.resolve("OK");
  }

  get(key: string) {
    return this.track("get") ?? Promise.resolve(this.read(key)?.value ?? null);
  }

  set(key: string, value: string, ...args: Array<string | number>) {
    const failure = this.track("set");
    if (failure) return failure;

    let ttlMs: number | null = null;
    let nx = false;
    for (let index = 0; index < args.length; index += 1) {
      const token = String(args[index]).toUpperCase();
      if (token === "PX") {
        ttlMs = Number(args[index + 1]);
        index += 1;
      } else if (token === "EX") {
        ttlMs = Number(args[index + 1]) * 1000;
        index += 1;
      } else if (token === "NX") {
        nx = true;
      }
    }

    if (nx && this.read(key)) {
      return Promise.resolve(null);
    }
    MockRedis.store.set(key, { value: String(value), expiresAt: ttlMs === null ? null : Date.now() + ttlMs });
    return Promise.resolve("OK");
  }

  incr(key: string) {
    const failure = this.track("incr");
    if (failure) return failure;
    const entry = this.read(key);
    const next = Number(entry?.value ?? 0) + 1;
    MockRedis.store.set(key, { value: String(next), expiresAt: entry?.expiresAt ?? null });
    return Promise.resolve(next);
  }

  pexpire(key: string, ttlMs: number) {
    const failure = this.track("pexpire");
    if (failure) return failure;
    const entry = this.read(key);
    if (!entry) return Promise.resolve(0);
    entry.expiresAt = Date.now() + ttlMs;
    return Promise.resolve(1);
  }

  eval(_script: string, _numKeys: number, key: string, ...argv: Array<string | number>) {
    const failure = this.track("eval");
    if (failure) return failure;

    const capacity = Number(argv[0]);
    const refill = Number(argv[1]);
    const now = Number(argv[2]);
    const ttl = Number(argv[3]);

    const existing = MockRedis.buckets.get(key);
    let tokens = capacity;
    let updated = now;
    if (existing && existing.expiresAt > Date.now()) {
      tokens = existing.tokens;
      updated = existing.updated;
      const refillTokens = Math.max(0, now - updated) * refill;
      if (refillTokens > 0) {
        tokens = Math.min(capacity, tokens + refillTokens);
        updated = now;
      }
    }

    let allowed = 0;
    if (tokens >= 1) {
      tokens -= 1;
      allowed = 1;
    }
    MockRedis.buckets.set(key, { tokens, updated, expiresAt: Date.now() + ttl });

    const remaining = Math.max(0, Math.floor(tokens));
    let retryAfter = 0;
    if (allowed === 0) {
      retryAfter = refill > 0 ? Math.ceil((1 - tokens) / refill) : ttl / 1000;
    }
    return Promise.resolve([allowed, remaining, updated + ttl, retryAfter]);
  }
}
