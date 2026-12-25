'use strict';

function fill(id, rows) {
  document.getElementById(id).replaceChildren(
    ...rows.map(([name, value, bad]) => {
      const row = document.createElement('tr');
      const head = document.createElement('th');
      const cell = document.createElement('td');
      head.scope = 'row';
      head.textContent = name;
      cell.textContent = value ?? 'unknown';
      if (bad) cell.className = 'no';
      row.append(head, cell);
      return row;
    })
  );
}

const DELAYS = {
  AWAITING_PAYMENT: 'Waiting for payment',
  RESTAURANT_PREPARATION_DELAY: 'Restaurant is taking longer',
  RIDER_SEARCH_DELAY: 'No free rider found',
  RIDER_OFFER_EXPIRED: 'Riders let the offer expire',
  LOCATION_STALE: 'Rider location is old',
  UNKNOWN_OR_INSUFFICIENT_DATA: 'Unknown / insufficient data',
};

const seconds = (ms) => (ms === null ? 'no data' : `${(ms / 1000).toFixed(1)} s`);

async function refresh() {
  const state = document.getElementById('state');
  try {
    const response = await fetch('/api/demo/metrics');
    if (!response.ok) throw new Error(`status ${response.status}`);
    const m = await response.json();
    const { last_24_hours: day, now, all_time: ever } = m;
    fill('safety', [
      ['Orders with two riders', ever.double_assignments, ever.double_assignments > 0],
      ['Riders over capacity', ever.capacity_violations, ever.capacity_violations > 0],
      ['Riders whose slots do not add up', ever.slot_mismatches, ever.slot_mismatches > 0],
      ['Reservations of deleted riders', ever.reservations_without_rider, ever.reservations_without_rider > 0],
      ['Slots reserved now', now.slots_reserved],
      ['Reservation conflicts, handled safely, 24 h', day.reservation_conflicts],
    ]);
    fill('dispatch', [
      ['Ready to first offer, median, 24 h', seconds(day.ready_to_offer_ms.p50)],
      ['Ready to first offer, p95, 24 h', seconds(day.ready_to_offer_ms.p95)],
      ['Searches measured, 24 h', day.ready_to_offer_ms.samples],
      ['Orders searching for a rider now', now.orders_searching],
      ['Orders whose search stopped after an hour', now.orders_search_stopped],
      ['Longest wait of a searching order now', seconds(now.oldest_waiting_ms)],
      ['Queue backlog now', now.queue_backlog],
      ['Oldest unsent event now', seconds(now.outbox_oldest_pending_ms)],
      ['Offers past their deadline now', now.offers_overdue, now.offers_overdue > 0],
      ['Jobs that had to run again', ever.stalled_jobs],
      ['Events that failed', ever.outbox_failed, ever.outbox_failed > 0],
    ]);
    fill('orders', ['PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED'].map((s) => [s, day.orders[s] ?? 0]));
    fill('offers', [
      ['Offers open', day.offers.PENDING ?? 0],
      ['Offers of a second order on the same route', day.batched_offers],
      ['Offers accepted', day.offers.ACCEPTED ?? 0],
      ['Offers expired', day.offers.EXPIRED ?? 0],
      ['Riders online', now.riders_online],
      ['Riders at capacity', now.riders_at_capacity],
    ]);
    const delayed = day.delay_reasons.reduce((sum, { count }) => sum + count, 0);
    fill('delays', day.delay_reasons.map(({ reason, count }) =>
      [DELAYS[reason] ?? reason, `${count} (${delayed ? Math.round((100 * count) / delayed) : 0}%)`]));
    const updated = new Date(m.generated_at).toLocaleTimeString('en-GB');
    document.getElementById('delays-note').textContent = `${delayed
      ? `${delayed} of ${day.unfinished_orders} unfinished orders from the last 24 hours are delayed.`
      : `No delayed orders among ${day.unfinished_orders} unfinished ones from the last 24 hours.`} At most the newest 2,000 are checked. Updated ${updated}.`;
    state.textContent = `Updated ${updated}. Refreshes every 10 seconds.`;
  } catch (error) {
    state.textContent = `Could not load metrics: ${error.message}. Trying again.`;
  }
}

refresh();
setInterval(refresh, 10000);
