/**
 * Frontend-only server visibility flag for the Goal Planner workspace.
 *
 * Intentionally disabled by default (including production) so the feature
 * is not exposed unconditionally until local verification and upstream
 * integration checkpoints are complete.
 *
 * To enable locally in Next.js server runtime, set in `frontend/.env.local`:
 *   SPENDSENSE_ENABLE_GOAL_PLANNER=true
 */
export function isGoalPlannerEnabledOnServer(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return env.SPENDSENSE_ENABLE_GOAL_PLANNER?.trim().toLowerCase() === 'true';
}
