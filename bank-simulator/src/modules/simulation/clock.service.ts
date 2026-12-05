import type { Pool } from 'pg';
import { withTransaction } from '../../database/pool.js';
import { ConflictError, ValidationError } from '../../shared/errors.js';
import {
  addDaysIst,
  addMonthsIst,
  addWeeksIst,
  daysBetweenIst,
  formatDbCalendarDate,
  parseCalendarDate,
  toIstDateString,
} from '../../shared/ist-date.js';

export type ClockMode = 'PAUSED' | 'RUNNING' | 'REAL_TIME';

export interface SimulationClockDTO {
  clock_id: string;
  current_business_date: string;
  mode: ClockMode;
  real_time_anchor_utc: string | null;
  day_tick_count: string;
  updated_at: string;
}

export type DayTickCallback = (businessDate: string) => Promise<void>;

const MAX_SINGLE_ADVANCE_DAYS = 400;

function formatPgDate(val: string | Date): string {
  return formatDbCalendarDate(val);
}

function mapClockRow(row: Record<string, unknown>): SimulationClockDTO {
  return {
    clock_id: String(row.clock_id),
    current_business_date: formatPgDate(row.current_business_date as string | Date),
    mode: String(row.mode) as ClockMode,
    real_time_anchor_utc: row.real_time_anchor_utc
      ? new Date(String(row.real_time_anchor_utc)).toISOString()
      : null,
    day_tick_count: String(row.day_tick_count),
    updated_at: new Date(String(row.updated_at)).toISOString(),
  };
}

export class VirtualClockService {
  constructor(private readonly pool: Pool) {}

  async ensureClock(
    initialBusinessDate: string = toIstDateString(),
    clockId: string = 'default',
  ): Promise<SimulationClockDTO> {
    const cleanDate = parseCalendarDate(initialBusinessDate, 'initial_business_date');
    const res = await this.pool.query<Record<string, unknown>>(
      `INSERT INTO public.simulation_clocks (clock_id, current_business_date, mode)
       VALUES ($1, $2::date, 'RUNNING')
       ON CONFLICT (clock_id) DO UPDATE SET clock_id = public.simulation_clocks.clock_id
       RETURNING *`,
      [clockId, cleanDate],
    );
    return mapClockRow(res.rows[0]);
  }

  async setStartDate(startDate: string, clockId: string = 'default'): Promise<SimulationClockDTO> {
    const cleanDate = parseCalendarDate(startDate, 'start_business_date');
    const res = await this.pool.query<Record<string, unknown>>(
      `INSERT INTO public.simulation_clocks (clock_id, current_business_date, mode, day_tick_count)
       VALUES ($1, $2::date, 'RUNNING', 0)
       ON CONFLICT (clock_id) DO UPDATE
         SET current_business_date = $2::date,
             real_time_anchor_utc = CASE
               WHEN public.simulation_clocks.mode = 'REAL_TIME' THEN now()
               ELSE NULL
             END
       RETURNING *`,
      [clockId, cleanDate],
    );
    return mapClockRow(res.rows[0]);
  }

  async getClockState(clockId: string = 'default'): Promise<SimulationClockDTO> {
    return this.ensureClock(toIstDateString(), clockId);
  }

  async setMode(
    mode: ClockMode,
    clockId: string = 'default',
    nowUtc: Date = new Date(),
  ): Promise<SimulationClockDTO> {
    if (!['PAUSED', 'RUNNING', 'REAL_TIME'].includes(mode)) {
      throw new ValidationError(`Invalid clock mode "${mode}".`);
    }
    await this.ensureClock(toIstDateString(nowUtc), clockId);
    const res = await this.pool.query<Record<string, unknown>>(
      `UPDATE public.simulation_clocks
       SET mode = $2,
           real_time_anchor_utc = CASE WHEN $2 = 'REAL_TIME' THEN $3::timestamptz ELSE NULL END
       WHERE clock_id = $1
       RETURNING *`,
      [clockId, mode, nowUtc.toISOString()],
    );
    return mapClockRow(res.rows[0]);
  }

  async pauseClock(clockId: string = 'default'): Promise<SimulationClockDTO> {
    return this.setMode('PAUSED', clockId);
  }

  async resumeClock(clockId: string = 'default'): Promise<SimulationClockDTO> {
    return this.setMode('RUNNING', clockId);
  }

  /**
   * Synchronizes elapsed IST calendar days when the clock is operating in REAL_TIME mode.
   */
  async syncRealTime(
    onDayTick: DayTickCallback,
    clockId: string = 'default',
    nowUtc: Date = new Date(),
  ): Promise<{ clock: SimulationClockDTO; advancedDates: string[] }> {
    const clock = await this.getClockState(clockId);
    if (clock.mode !== 'REAL_TIME' || !clock.real_time_anchor_utc) {
      return { clock, advancedDates: [] };
    }
    const anchorIst = toIstDateString(new Date(clock.real_time_anchor_utc));
    const nowIst = toIstDateString(nowUtc);
    const elapsedDays = daysBetweenIst(anchorIst, nowIst);
    if (elapsedDays <= 0) {
      return { clock, advancedDates: [] };
    }
    const targetDate = addDaysIst(clock.current_business_date, elapsedDays);
    const res = await this.advanceToDate(targetDate, onDayTick, clockId, true);
    await this.pool.query(
      `UPDATE public.simulation_clocks SET real_time_anchor_utc = $2::timestamptz WHERE clock_id = $1`,
      [clockId, nowUtc.toISOString()],
    );
    return {
      clock: await this.getClockState(clockId),
      advancedDates: res.advancedDates,
    };
  }

  async advanceByDays(
    days: number,
    onDayTick: DayTickCallback,
    clockId: string = 'default',
  ): Promise<{ clock: SimulationClockDTO; advancedDates: string[] }> {
    if (!Number.isInteger(days) || days < 1 || days > MAX_SINGLE_ADVANCE_DAYS) {
      throw new ValidationError(`days must be an integer between 1 and ${MAX_SINGLE_ADVANCE_DAYS}.`);
    }
    const current = await this.getClockState(clockId);
    return this.advanceToDate(addDaysIst(current.current_business_date, days), onDayTick, clockId);
  }

  async advanceByWeeks(
    weeks: number,
    onDayTick: DayTickCallback,
    clockId: string = 'default',
  ): Promise<{ clock: SimulationClockDTO; advancedDates: string[] }> {
    if (!Number.isInteger(weeks) || weeks < 1 || weeks > 54) {
      throw new ValidationError('weeks must be an integer between 1 and 54.');
    }
    const current = await this.getClockState(clockId);
    return this.advanceToDate(addWeeksIst(current.current_business_date, weeks), onDayTick, clockId);
  }

  async advanceByMonths(
    months: number,
    onDayTick: DayTickCallback,
    clockId: string = 'default',
  ): Promise<{ clock: SimulationClockDTO; advancedDates: string[] }> {
    if (!Number.isInteger(months) || months < 1 || months > 12) {
      throw new ValidationError('months must be an integer between 1 and 12.');
    }
    const current = await this.getClockState(clockId);
    return this.advanceToDate(addMonthsIst(current.current_business_date, months), onDayTick, clockId);
  }

  async advanceToDate(
    targetDateRaw: string,
    onDayTick: DayTickCallback,
    clockId: string = 'default',
    allowWhenRealTime: boolean = false,
  ): Promise<{ clock: SimulationClockDTO; advancedDates: string[] }> {
    const targetDate = parseCalendarDate(targetDateRaw, 'target_date');
    await this.ensureClock(targetDate, clockId);

    // Check current clock bounds before stepping day by day.
    const initialCheck = await withTransaction(this.pool, async (client) => {
      const rowRes = await client.query<Record<string, unknown>>(
        'SELECT * FROM public.simulation_clocks WHERE clock_id = $1 FOR UPDATE',
        [clockId],
      );
      return mapClockRow(rowRes.rows[0]);
    });

    if (initialCheck.mode === 'PAUSED') {
      throw new ConflictError(
        'Virtual banking clock is PAUSED. Resume the clock before advancing simulated time.',
        'CLOCK_PAUSED',
      );
    }
    if (initialCheck.mode === 'REAL_TIME' && !allowWhenRealTime) {
      throw new ConflictError(
        'Clock is in REAL_TIME mode; switch to RUNNING mode for manual future advancement.',
        'CLOCK_REAL_TIME_MODE',
      );
    }

    const totalDays = daysBetweenIst(initialCheck.current_business_date, targetDate);
    if (totalDays < 0) {
      throw new ValidationError(
        `target_date (${targetDate}) cannot precede current_business_date (${initialCheck.current_business_date}).`,
      );
    }
    if (totalDays > MAX_SINGLE_ADVANCE_DAYS) {
      throw new ValidationError(
        `Cannot advance more than ${MAX_SINGLE_ADVANCE_DAYS} days in a single request.`,
      );
    }
    if (totalDays === 0) {
      return { clock: initialCheck, advancedDates: [] };
    }

    const advancedDates: string[] = [];
    for (let step = 1; step <= totalDays; step++) {
      const nextDate = addDaysIst(initialCheck.current_business_date, step);

      // Update clock persistently per simulated day so restarts resume strictly from last completed day.
      await withTransaction(this.pool, async (client) => {
        const res = await client.query<Record<string, unknown>>(
          'SELECT mode, current_business_date FROM public.simulation_clocks WHERE clock_id = $1 FOR UPDATE',
          [clockId],
        );
        const mode = String(res.rows[0].mode) as ClockMode;
        if (mode === 'PAUSED') {
          throw new ConflictError('Clock was paused concurrently during advancement.', 'CLOCK_PAUSED');
        }
        await client.query(
          `UPDATE public.simulation_clocks
           SET current_business_date = $2::date,
               day_tick_count = day_tick_count + 1
           WHERE clock_id = $1`,
          [clockId, nextDate],
        );
      });

      await onDayTick(nextDate);
      advancedDates.push(nextDate);
    }

    return {
      clock: await this.getClockState(clockId),
      advancedDates,
    };
  }
}
