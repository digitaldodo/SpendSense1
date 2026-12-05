import type { BankSimModuleDescriptor } from '../index.js';

export * from './prng.js';
export * from './clock.service.js';
export * from './personas.js';
export * from './scenarios.js';
export * from './simulation.service.js';
export * from './simulation.routes.js';

export const SIMULATION_MODULE: BankSimModuleDescriptor = {
  name: 'simulation',
  targetPhase: 'Task 03',
  status: 'active_task_03',
  responsibility: 'Seeded Indian personas, scenarios, virtual banking clock, and deterministic recurring activity execution.',
};
