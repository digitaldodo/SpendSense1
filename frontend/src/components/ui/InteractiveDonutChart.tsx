'use client';

import React, { useMemo, useState } from 'react';

export interface DonutSegment {
  id: string;
  label: string;
  value: number;
  formattedValue: string;
  percentage: number;
  color: string;
  transactionCount?: number;
  isUncategorized?: boolean;
}

interface InteractiveDonutChartProps {
  segments: DonutSegment[];
  centerLabel: string;
  centerValue: string;
  centerSublabel?: string;
  selectedId?: string | null;
  onSelectSegment?: (segment: DonutSegment) => void;
  size?: number;
  strokeWidth?: number;
  ariaLabel: string;
}

function polarToCartesian(cx: number, cy: number, r: number, angleDeg: number) {
  const rad = ((angleDeg - 90) * Math.PI) / 180;
  return {
    x: cx + r * Math.cos(rad),
    y: cy + r * Math.sin(rad),
  };
}

function buildArcPath(cx: number, cy: number, r: number, startAngle: number, endAngle: number): string {
  const safeEnd = endAngle - startAngle >= 359.9 ? startAngle + 359.89 : endAngle;
  const start = polarToCartesian(cx, cy, r, safeEnd);
  const end = polarToCartesian(cx, cy, r, startAngle);
  const largeArcFlag = safeEnd - startAngle <= 180 ? '0' : '1';
  return `M ${start.x.toFixed(2)} ${start.y.toFixed(2)} A ${r} ${r} 0 ${largeArcFlag} 0 ${end.x.toFixed(2)} ${end.y.toFixed(2)}`;
}

/**
 * Accessible Ledger-Minimal SVG Donut Visualization.
 * Supports hover/focus highlights, keyboard slice navigation, and inline center readouts.
 */
export function InteractiveDonutChart({
  segments,
  centerLabel,
  centerValue,
  centerSublabel,
  selectedId = null,
  onSelectSegment,
  size = 152,
  strokeWidth = 20,
  ariaLabel,
}: InteractiveDonutChartProps) {
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const activeId = hoveredId ?? selectedId;

  const nonZero = useMemo(() => segments.filter((s) => s.value > 0), [segments]);
  const totalValue = useMemo(() => nonZero.reduce((sum, s) => sum + s.value, 0), [nonZero]);

  const arcs = useMemo(() => {
    if (totalValue <= 0 || nonZero.length === 0) return [];
    const gapDeg = nonZero.length > 1 ? 2.2 : 0;
    const totalGap = gapDeg * nonZero.length;
    const usableDeg = Math.max(10, 360 - totalGap);
    let cursor = 0;
    return nonZero.map((seg) => {
      const span = Math.max(1.6, (seg.value / totalValue) * usableDeg);
      const startAngle = cursor;
      const endAngle = cursor + span;
      cursor = endAngle + gapDeg;
      return { segment: seg, startAngle, endAngle };
    });
  }, [nonZero, totalValue]);

  const activeSegment = nonZero.find((s) => s.id === activeId) ?? null;
  const cx = size / 2;
  const cy = size / 2;
  const radius = Math.max(18, (size - strokeWidth) / 2 - 4);

  return (
    <div className="relative inline-flex items-center justify-center shrink-0" style={{ width: size, height: size }}>
      <svg
        width={size}
        height={size}
        viewBox={`0 0 ${size} ${size}`}
        role="img"
        aria-label={ariaLabel}
        className="overflow-visible select-none"
      >
        <circle
          cx={cx}
          cy={cy}
          r={radius}
          fill="none"
          stroke="var(--border-hairline)"
          strokeWidth={strokeWidth}
          opacity={0.45}
        />

        {arcs.map(({ segment, startAngle, endAngle }) => {
          const isActive = activeSegment?.id === segment.id;
          const isDimmed = Boolean(activeSegment && activeSegment.id !== segment.id);
          const path = buildArcPath(cx, cy, radius, startAngle, endAngle);
          return (
            <path
              key={segment.id}
              d={path}
              fill="none"
              stroke={segment.color}
              strokeWidth={isActive ? strokeWidth + 3.5 : strokeWidth}
              strokeDasharray={segment.isUncategorized ? '4 2.5' : undefined}
              strokeLinecap="butt"
              opacity={isDimmed ? 0.35 : 0.96}
              tabIndex={onSelectSegment ? 0 : undefined}
              role={onSelectSegment ? 'button' : undefined}
              aria-label={`Highlight ${segment.label}: ${segment.formattedValue}, ${segment.percentage}% of total`}
              aria-pressed={selectedId === segment.id}
              onMouseEnter={() => setHoveredId(segment.id)}
              onMouseLeave={() => setHoveredId((prev) => (prev === segment.id ? null : prev))}
              onFocus={() => setHoveredId(segment.id)}
              onBlur={() => setHoveredId((prev) => (prev === segment.id ? null : prev))}
              onClick={() => onSelectSegment?.(segment)}
              onKeyDown={(e) => {
                if ((e.key === 'Enter' || e.key === ' ') && onSelectSegment) {
                  e.preventDefault();
                  onSelectSegment(segment);
                }
              }}
              className={`transition-all duration-150 ${onSelectSegment ? 'cursor-pointer focus:outline-none' : ''}`}
            />
          );
        })}
      </svg>

      {/* Center summary readout inside donut ring */}
      <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center px-4 text-center">
        <span className="max-w-full truncate text-[9px] font-semibold uppercase tracking-[0.08em] text-[var(--text-muted)]">
          {activeSegment ? activeSegment.label : centerLabel}
        </span>
        <span className="mt-0.5 max-w-full truncate font-mono text-xs font-bold text-[var(--text-primary)]">
          {activeSegment ? activeSegment.formattedValue : centerValue}
        </span>
        <span className="mt-0.5 text-[9px] font-mono text-[var(--text-secondary)]">
          {activeSegment
            ? `${activeSegment.percentage}%${typeof activeSegment.transactionCount === 'number' ? ` · ${activeSegment.transactionCount} tx` : ''}`
            : centerSublabel || ''}
        </span>
      </div>
    </div>
  );
}
