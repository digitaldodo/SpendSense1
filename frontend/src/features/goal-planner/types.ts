export type GoalPriorityTier = 1 | 2 | 3;

export type GoalStatus =
  | 'completed'
  | 'on_track'
  | 'delayed'
  | 'unattainable'
  | 'inactive';

export type GoalFundingStatus =
  | 'fully_funded'
  | 'partially_funded'
  | 'unfunded'
  | 'completed'
  | 'inactive';

export interface GoalWithProgressDTO {
  id: string;
  name: string;
  description: string | null;
  targetAmountPaise: string;
  currentSavedPaise: string;
  monthlyContributionPaise: string;
  targetDate: string;
  priorityTier: GoalPriorityTier;
  isActive: boolean;
  deletedAt: string | null;
  createdAt: string;
  updatedAt: string;
  progressBps: number;
  progressPercent: number;
  shortfallPaise: string;
  status: GoalStatus;
  monthsToComplete: number | null;
  projectedCompletionDate: string | null;
  delayMonths: number | null;
}

export interface GoalAllocationDTO {
  goalId: string;
  allocatedPaise: string;
  desiredPaise: string;
  fundingStatus: GoalFundingStatus;
}

export interface GoalContributionDTO {
  id: string;
  goalId: string;
  amountPaise: string;
  contributionDate: string;
  notes: string | null;
  idempotencyKey: string | null;
  createdAt: string;
}

export interface GoalCommitmentEntryDTO {
  id: string;
  name: string;
  priorityTier: GoalPriorityTier;
  monthlyContributionPaise: string;
  shortfallPaise: string;
  paidThisCyclePaise: string;
  remainingUnpaidPaise: string;
  targetDate: string;
}

export interface GoalCommitmentDTO {
  cycleStart: string;
  cycleEnd: string;
  totalMonthlyContributionPaise: string;
  totalShortfallPaise: string;
  paidThisCyclePaise: string;
  remainingUnpaidPaise: string;
  goals: GoalCommitmentEntryDTO[];
}

export interface ListGoalsQuery {
  include_deleted?: boolean;
  available_monthly_savings_paise?: string;
  as_of_date?: string;
}

export interface ListGoalsResponse {
  goals: GoalWithProgressDTO[];
  allocations: GoalAllocationDTO[];
  commitments: GoalCommitmentDTO;
  summary: {
    totalAllocatedPaise: string;
    totalUnfundedPaise: string;
    availableMonthlySavingsPaise: string;
    asOfDate: string;
  };
}

export interface CreateGoalRequest {
  id?: string;
  name: string;
  description?: string | null;
  targetAmountPaise: string;
  monthlyContributionPaise?: string;
  targetDate: string;
  priorityTier?: GoalPriorityTier;
  isActive?: boolean;
  initialSavedPaise?: string;
  initialContributionId?: string;
  initialContributionDate?: string;
  initialNotes?: string | null;
  idempotencyKey?: string | null;
}

export interface CreateGoalResponse {
  goal: GoalWithProgressDTO;
}

export interface GoalDetailResponse {
  goal: GoalWithProgressDTO;
  contributions: GoalContributionDTO[];
}

export interface UpdateGoalRequest {
  name?: string;
  description?: string | null;
  targetAmountPaise?: string;
  monthlyContributionPaise?: string;
  targetDate?: string;
  priorityTier?: GoalPriorityTier;
  isActive?: boolean;
}

export interface UpdateGoalResponse {
  goal: GoalWithProgressDTO;
}

export interface SoftDeleteGoalResponse {
  deleted: true;
  id: string;
  deletedAt: string;
}

export interface RecordContributionRequest {
  id?: string;
  amountPaise: string;
  contributionDate?: string;
  notes?: string | null;
  idempotencyKey?: string | null;
}

export interface RecordContributionResponse {
  contribution: GoalContributionDTO;
  goal: GoalWithProgressDTO;
  replayed: boolean;
}

export interface ListContributionsResponse {
  goalId: string;
  contributions: GoalContributionDTO[];
}
