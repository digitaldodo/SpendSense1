import type { BankSimModuleDescriptor } from '../index.js';

/** Seeded deterministic transaction & anomaly simulation boundary (Task 04+). */
export interface DeterministicSimulationSeed {
  readonly seed: string;
  readonly timezone: 'Asia/Kolkata';
}

export const SIMULATION_MODULE: BankSimModuleDescriptor = {
  name: 'simulation',
  targetPhase: 'Task 04',
  status: 'planned_foundation',
  responsibility: 'Seeded pseudo-random Indian UPI/salary/utility/reversal streams for repeatable verification.',
};
