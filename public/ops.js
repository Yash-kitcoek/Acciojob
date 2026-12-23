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

const seconds = (ms) => (ms === null ? 'no data' : `${(ms / 1000).toFixed(1)} s`);

async function refresh() {
  const state = document.getElementById('state');
  try {
    const response = await fetch('/api/demo/metrics');
    if (!response.ok) throw new Error(`status ${response.status}`);
    const m = await response.json();
    fill('safety', [
      ['Orders with two riders', m.double_assignments, m.double_assignments > 0],
      ['Riders over capacity', m.capacity_violations, m.capacity_violations > 0],
      ['Reservation conflicts, handled safely', m.reservation_conflicts],
    ]);
    fill('dispatch', [
      ['Ready to first offer, average', seconds(m.ready_to_offer_ms.average)],
      ['Ready to first offer, p95', seconds(m.ready_to_offer_ms.p95)],
      ['Searches measured', m.ready_to_offer_ms.samples],
      ['Queue backlog', m.queue_backlog],
      ['Orders with no rider available', m.orders_without_rider],
    ]);
    fill('orders', ['PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED'].map((s) => [s, m.orders[s] ?? 0]));
    fill('offers', [
      ['Offers open', m.offers.PENDING ?? 0],
      ['Offers accepted', m.offers.ACCEPTED ?? 0],
      ['Offers expired', m.offers.EXPIRED ?? 0],
      ['Riders online', m.riders.online],
      ['Riders at capacity', m.riders.at_capacity],
    ]);
    state.textContent = `Updated ${new Date(m.generated_at).toLocaleTimeString('en-GB')}. Refreshes every 10 seconds.`;
  } catch (error) {
    state.textContent = `Could not load metrics: ${error.message}. Trying again.`;
  }
}

refresh();
setInterval(refresh, 10000);
