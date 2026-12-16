export class RefreshSchedule {
  constructor({ autoIntervalMs = 60000, manualIntervalMs = 5000 } = {}) {
    this.autoIntervalMs = autoIntervalMs;
    this.manualIntervalMs = manualIntervalMs;
    this.busy = false;
    this.autoAfter = 0;
    this.manualAfter = 0;
    this.limitedUntil = 0;
    this.connectionFailures = 0;
  }

  waitMs(now = Date.now()) { return Math.max(0, this.manualAfter - now, this.limitedUntil - now); }
  canStart({ manual = false, now = Date.now() } = {}) {
    return !this.busy && now >= this.limitedUntil && now >= (manual ? this.manualAfter : this.autoAfter);
  }
  begin(options = {}) {
    if (!this.canStart(options)) return false;
    const now = options.now ?? Date.now();
    this.busy = true;
    this.manualAfter = now + this.manualIntervalMs;
    this.autoAfter = now + this.autoIntervalMs;
    return true;
  }
  finish({ usable = true, connectionFailed = false, now = Date.now() } = {}) {
    this.busy = false;
    if (!usable) this.manualAfter = now;
    this.connectionFailures = connectionFailed ? this.connectionFailures + 1 : 0;
    const multiplier = connectionFailed ? Math.min(5, 2 ** (this.connectionFailures - 1)) : 1;
    this.autoAfter = now + this.autoIntervalMs * multiplier;
  }
  rateLimit(retryAfter, now = Date.now()) {
    let delay = retryAfter && /^\d+$/.test(retryAfter) ? Number(retryAfter) * 1000 : retryAfter ? Date.parse(retryAfter) - now : 60000;
    if (!Number.isFinite(delay)) delay = 60000;
    this.limitedUntil = Math.max(this.limitedUntil, now + Math.max(0, delay));
  }
}
