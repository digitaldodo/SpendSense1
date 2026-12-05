export type {
  PaymentMode,
  CashFlowBaselineInput,
  EmiSustainability,
  EmiSimulatorPortInput,
  EmiSimulatorResult,
  EmiSimulatorPortResult,
  EmiSimulatorPort,
  LiquidityAssessment,
  LiquidityImpact,
  CashAccumulationFeasibility,
  EmiImpact,
  GoalImpact,
  PurchaseSimulatorInput,
  PurchaseSimulateOutput,
  PurchaseSimulateResult,
  Output,
} from '../contracts/types.js';

export {
  validateEmiProviderOutput,
  computeLiquidityImpact,
  computeWindowedMonthsToComplete,
  simulateCashPurchase,
  simulateEmiPurchase,
  simulatePurchase,
} from './calculations.js';
