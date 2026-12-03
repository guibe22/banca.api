export type CircuitState = 'CLOSED' | 'OPEN' | 'HALF_OPEN';

export interface CircuitBreakerOptions {
  maxAttempts?: number;
  baseDelayMs?: number;
  jitterMs?: number;
}

/**
 * Circuit Breaker por proveedor externo con reintentos de backoff exponencial + jitter.
 * - Abre el circuito tras `threshold` fallos consecutivos por `cooldownMs`.
 * - Tras expirar el cooldown entra en `HALF_OPEN` y cierra nuevamente si la siguiente llamada tiene éxito.
 */
export class ProviderCircuitBreaker {
  private failures = 0;
  private openUntil = 0;
  private readonly maxAttempts: number;
  private readonly baseDelayMs: number;
  private readonly jitterMs: number;

  constructor(
    private readonly threshold = 5,
    private readonly cooldownMs = 120_000,
    options?: CircuitBreakerOptions,
  ) {
    this.maxAttempts = Math.max(1, options?.maxAttempts ?? 3);
    this.baseDelayMs = Math.max(0, options?.baseDelayMs ?? 500);
    this.jitterMs = Math.max(0, options?.jitterMs ?? 250);
  }

  getState(now = Date.now()): CircuitState {
    if (this.openUntil > 0 && now < this.openUntil) return 'OPEN';
    if (this.openUntil > 0 && now >= this.openUntil) return 'HALF_OPEN';
    return 'CLOSED';
  }

  getFailureCount(): number {
    return this.failures;
  }

  reset(): void {
    this.failures = 0;
    this.openUntil = 0;
  }

  async exec<T>(fn: () => Promise<T>): Promise<T> {
    const now = Date.now();
    if (this.openUntil > 0 && now < this.openUntil) {
      throw new Error('CIRCUIT_OPEN');
    }

    for (let attempt = 0; attempt < this.maxAttempts; attempt++) {
      try {
        const res = await fn();
        this.failures = 0;
        this.openUntil = 0;
        return res;
      } catch (err) {
        const isLastAttempt = attempt === this.maxAttempts - 1;
        if (isLastAttempt) {
          this.failures += 1;
          if (this.failures >= this.threshold) {
            this.openUntil = Date.now() + this.cooldownMs;
          }
          throw err;
        }
        const delayMs = this.baseDelayMs * 2 ** attempt + Math.random() * this.jitterMs;
        if (delayMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, delayMs));
        }
      }
    }

    throw new Error('UNREACHABLE');
  }
}
