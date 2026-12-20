import {
  isInTripMilestoneAheadWindow,
  isInTripMilestoneDueWindow,
  isInTripMilestoneReminderWindow,
  tripMilestoneReminderDedupeKey,
  tripMilestoneRemindersDue,
} from './trip-milestone-reminder.util';
import type { Trip } from 'src/trips/entities/trip.entity';

function tripFixture(partial: Partial<Trip>): Trip {
  return {
    id: 1,
    companyId: 1,
    maneuverCode: 'TST-1',
    clientName: 'Cliente',
    status: 'scheduled',
    plannedDepartureAt: new Date('2026-11-24T07:10:00.000Z'),
    plannedArrivalAt: new Date('2026-11-25T16:00:00.000Z'),
    plannedCompletionAt: new Date('2026-11-27T02:10:00.000Z'),
    ...partial,
  } as Trip;
}

describe('trip-milestone-reminder.util', () => {
  it('fires ahead from T-1h until the event instant', () => {
    const eventAt = new Date('2026-11-23T17:00:00.000Z');
    expect(
      isInTripMilestoneAheadWindow(
        eventAt,
        new Date('2026-11-23T16:00:00.000Z').getTime(),
      ),
    ).toBe(true);
    expect(
      isInTripMilestoneAheadWindow(
        eventAt,
        new Date('2026-11-23T16:59:59.000Z').getTime(),
      ),
    ).toBe(true);
    expect(
      isInTripMilestoneAheadWindow(
        eventAt,
        new Date('2026-11-23T15:59:59.000Z').getTime(),
      ),
    ).toBe(false);
    expect(
      isInTripMilestoneAheadWindow(
        eventAt,
        new Date('2026-11-23T17:00:00.000Z').getTime(),
      ),
    ).toBe(false);
    expect(isInTripMilestoneReminderWindow(eventAt, eventAt.getTime())).toBe(
      false,
    );
  });

  it('fires due in a short catch-up window after the scheduled instant', () => {
    const eventAt = new Date('2026-11-23T17:00:00.000Z');
    expect(
      isInTripMilestoneDueWindow(
        eventAt,
        new Date('2026-11-23T16:59:59.000Z').getTime(),
      ),
    ).toBe(false);
    expect(
      isInTripMilestoneDueWindow(
        eventAt,
        new Date('2026-11-23T17:00:00.000Z').getTime(),
      ),
    ).toBe(true);
    expect(
      isInTripMilestoneDueWindow(
        eventAt,
        new Date('2026-11-23T17:04:00.000Z').getTime(),
      ),
    ).toBe(true);
    expect(
      isInTripMilestoneDueWindow(
        eventAt,
        new Date('2026-11-23T17:06:00.000Z').getTime(),
      ),
    ).toBe(false);
  });

  it('still fires ahead when the schedule is shortened inside the last hour', () => {
    const rescheduledAt = new Date('2026-11-23T16:30:00.000Z');
    const nowMs = new Date('2026-11-23T16:00:00.000Z').getTime();
    expect(isInTripMilestoneAheadWindow(rescheduledAt, nowMs)).toBe(true);
  });

  it('emits load ahead reminder for scheduled trip at T-1h', () => {
    const loadAt = new Date('2026-11-23T17:00:00.000Z');
    const nowMs = new Date('2026-11-23T16:00:30.000Z').getTime();
    const trip = tripFixture({ loadDate: loadAt, loadPlace: 'SSA' });
    const due = tripMilestoneRemindersDue(trip, nowMs);
    expect(due.map((d) => [d.milestone, d.phase])).toContainEqual(['load', 'ahead']);
    expect(due.find((d) => d.milestone === 'load')?.title).toContain('SSA');
    expect(due.find((d) => d.milestone === 'load')?.dedupeKey).toBe(
      tripMilestoneReminderDedupeKey(1, 'load', 'ahead', loadAt.toISOString()),
    );
  });

  it('emits due reminder at the scheduled instant', () => {
    const loadAt = new Date('2026-11-23T17:00:00.000Z');
    const nowMs = new Date('2026-11-23T17:05:00.000Z').getTime();
    const trip = tripFixture({ loadDate: loadAt });
    const due = tripMilestoneRemindersDue(trip, nowMs);
    expect(due.some((d) => d.milestone === 'load' && d.phase === 'due')).toBe(
      true,
    );
    expect(due.some((d) => d.milestone === 'load' && d.phase === 'ahead')).toBe(
      false,
    );
  });

  it('emits the five operative milestones when each is in ahead window', () => {
    const at = new Date('2026-11-23T18:00:00.000Z');
    const nowMs = new Date('2026-11-23T17:00:00.000Z').getTime();
    const trip = tripFixture({
      loadDate: at,
      plannedDepartureAt: at,
      plannedArrivalAt: at,
      plannedCompletionAt: at,
      emptyDeliveryAt: at,
      emptyDeliveryPlace: 'Patio',
    });
    const milestones = tripMilestoneRemindersDue(trip, nowMs).map(
      (d) => d.milestone,
    );
    expect(milestones.sort()).toEqual(
      ['arrival', 'completion', 'departure', 'empty_delivery', 'load'].sort(),
    );
  });

  it('uses distinct dedupe keys for ahead vs due and when the time changes', () => {
    const first = new Date('2026-11-23T18:00:00.000Z');
    const second = new Date('2026-11-23T19:30:00.000Z');
    expect(
      tripMilestoneReminderDedupeKey(9, 'arrival', 'ahead', first.toISOString()),
    ).not.toBe(
      tripMilestoneReminderDedupeKey(9, 'arrival', 'due', first.toISOString()),
    );
    expect(
      tripMilestoneReminderDedupeKey(9, 'arrival', 'ahead', first.toISOString()),
    ).not.toBe(
      tripMilestoneReminderDedupeKey(
        9,
        'arrival',
        'ahead',
        second.toISOString(),
      ),
    );
  });

  it('skips cancelled trips', () => {
    const at = new Date('2026-11-23T18:00:00.000Z');
    const nowMs = new Date('2026-11-23T17:00:00.000Z').getTime();
    const trip = tripFixture({
      status: 'cancelled',
      loadDate: at,
      plannedDepartureAt: at,
    });
    expect(tripMilestoneRemindersDue(trip, nowMs)).toEqual([]);
  });

  it('requires empty delivery place before reminding', () => {
    const at = new Date('2026-11-23T18:00:00.000Z');
    const nowMs = new Date('2026-11-23T17:00:00.000Z').getTime();
    const withoutPlace = tripFixture({
      emptyDeliveryAt: at,
      emptyDeliveryPlace: '  ',
    });
    expect(
      tripMilestoneRemindersDue(withoutPlace, nowMs).map((d) => d.milestone),
    ).not.toContain('empty_delivery');
  });

  it('allows load reminder while in_transit', () => {
    const loadAt = new Date('2026-11-23T18:00:00.000Z');
    const nowMs = new Date('2026-11-23T17:00:00.000Z').getTime();
    const trip = tripFixture({ status: 'in_transit', loadDate: loadAt });
    expect(
      tripMilestoneRemindersDue(trip, nowMs).some((d) => d.milestone === 'load'),
    ).toBe(true);
  });
});