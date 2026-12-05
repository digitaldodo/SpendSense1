/**
 * Deterministic 32-bit FNV-1a seeded Mulberry32 PRNG.
 * Supports sub-seed forking so per-day simulated event streams remain identical
 * regardless of pauses, restarts, or single-step vs multi-month advancement.
 */
export function hashSeedString(seed: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash === 0 ? 0x9e3779b9 : hash;
}

export class SeededPrng {
  private state: number;
  public steps = 0;

  constructor(private readonly seed: string) {
    this.state = hashSeedString(seed);
  }

  static fromSeed(seed: string): SeededPrng {
    return new SeededPrng(seed);
  }

  fork(tag: string): SeededPrng {
    return new SeededPrng(`${this.seed}|${tag}`);
  }

  /** Uniform float in [0, 1). Used strictly for probabilities and bounds selection, never money math. */
  next(): number {
    this.steps += 1;
    let t = (this.state += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  int(minInclusive: number, maxInclusive: number): number {
    if (maxInclusive < minInclusive) {
      throw new Error(`Invalid int range [${minInclusive}, ${maxInclusive}]`);
    }
    if (maxInclusive === minInclusive) return minInclusive;
    const span = maxInclusive - minInclusive + 1;
    return minInclusive + Math.floor(this.next() * span);
  }

  chance(probability: number): boolean {
    if (probability <= 0) return false;
    if (probability >= 1) return true;
    return this.next() < probability;
  }

  pick<T>(items: readonly T[]): T {
    if (items.length === 0) {
      throw new Error('Cannot pick from an empty array.');
    }
    return items[this.int(0, items.length - 1)];
  }

  /** Selects an exact bigint paise amount aligned to an integer step (e.g. 100n = whole rupees). */
  paiseInRange(minPaise: bigint, maxPaise: bigint, stepPaise: bigint = 100n): bigint {
    if (maxPaise < minPaise || stepPaise <= 0n) {
      throw new Error('Invalid paise range for SeededPrng.');
    }
    const totalSteps = Number((maxPaise - minPaise) / stepPaise);
    const chosenStep = BigInt(this.int(0, Math.max(0, totalSteps)));
    return minPaise + chosenStep * stepPaise;
  }
}
