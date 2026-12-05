'use client';

import React from 'react';
import { Badge, type BadgeVariant } from '@/components/ui/Badge';
import type { GoalFundingStatus, GoalPriorityTier, GoalStatus } from './types';

const PRIORITY_META: Record<GoalPriorityTier, { label: string; variant: BadgeVariant }> = {
  1: { label: 'P1 High', variant: 'essential' },
  2: { label: 'P2 Medium', variant: 'online' },
  3: { label: 'P3 Low', variant: 'neutral' },
};

const STATUS_META: Record<GoalStatus, { label: string; variant: BadgeVariant }> = {
  on_track: { label: 'On Track', variant: 'income' },
  completed: { label: 'Completed', variant: 'connected' },
  delayed: { label: 'Delayed', variant: 'warning' },
  unattainable: { label: 'Unattainable', variant: 'error' },
  inactive: { label: 'Paused', variant: 'neutral' },
};

const FUNDING_META: Record<GoalFundingStatus, { label: string; variant: BadgeVariant }> = {
  fully_funded: { label: 'Fully Funded', variant: 'success' },
  partially_funded: { label: 'Partial Pool', variant: 'warning' },
  unfunded: { label: 'Unfunded', variant: 'error' },
  completed: { label: 'Target Reached', variant: 'connected' },
  inactive: { label: 'Inactive', variant: 'neutral' },
};

export function GoalPriorityBadge({ tier }: { tier: GoalPriorityTier }) {
  const meta = PRIORITY_META[tier];
  return (
    <Badge variant={meta.variant} size="xs">
      {meta.label}
    </Badge>
  );
}

export function GoalStatusBadge({
  status,
  isDeleted = false,
}: {
  status: GoalStatus;
  isDeleted?: boolean;
}) {
  if (isDeleted) {
    return (
      <Badge variant="neutral" size="xs" dot>
        Deleted
      </Badge>
    );
  }
  const meta = STATUS_META[status];
  return (
    <Badge variant={meta.variant} size="xs" dot>
      {meta.label}
    </Badge>
  );
}

export function GoalFundingBadge({ fundingStatus }: { fundingStatus: GoalFundingStatus }) {
  const meta = FUNDING_META[fundingStatus];
  return (
    <Badge variant={meta.variant} size="xs">
      {meta.label}
    </Badge>
  );
}
