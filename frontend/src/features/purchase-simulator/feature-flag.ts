/**
 * Frontend-only server visibility flag for the Purchase Simulator workspace.
 *
 * Intentionally disabled by default (including production) and independent from
 * Goal Planner (`SPENDSENSE_ENABLE_GOAL_PLANNER`) and backend module flags.
 *
 * To enable locally in Next.js server runtime, set in `frontend/.env.local`:
 *   SPENDSENSE_ENABLE_PURCHASE_SIMULATOR=true
 */
export function isPurchaseSimulatorEnabledOnServer(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return (
    env.SPENDSENSE_ENABLE_PURCHASE_SIMULATOR?.trim().toLowerCase() === 'true'
  );
}
