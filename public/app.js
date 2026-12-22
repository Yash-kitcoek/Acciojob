/* Every marker, status and number on this page comes from the public API.
   The page plays all the outside parts: customer, restaurant, riders and payment provider. */
'use strict';

const $ = (selector) => document.querySelector(selector);
const LEG_PINGS = 8; // pings per leg: about 24 seconds, faster than real riding
const OFFER_SECONDS = 30;
const MENU = [
  { name: 'Paneer thali', quantity: 2, price: 24900 },
  { name: 'Lassi', quantity: 1, price: 6000 },
];

let session, riders, map;
let order = null;
let pings = 0;
const markers = new Map();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const clock = () => new Date().toLocaleTimeString('en-GB');

function log(text, kind = '') {
  const line = document.createElement('li');
  line.className = kind;
  line.textContent = `${clock()}  ${text}`;
  const list = $('#log ol');
  list.prepend(line);
  while (list.children.length > 80) list.lastChild.remove();
}

async function api(method, path, token, body, { quiet = false, headers = {} } = {}) {
  const startedAt = performance.now();
  const response = await fetch(path, {
    method,
    headers: {
      ...(token && { Authorization: `Bearer ${token}` }),
      ...(body && { 'Content-Type': 'application/json' }),
      ...headers,
    },
    body: typeof body === 'object' ? JSON.stringify(body) : body,
  });
  const data = await response.json().catch(() => ({}));
  const line = `${method} ${path}  ${response.status}  ${Math.round(performance.now() - startedAt)} ms`;
  if (!response.ok) {
    const message = data.error?.message || `Request failed (${response.status})`;
    log(`${line}  ${message}`, 'error');
    throw new Error(message);
  }
  if (!quiet) log(line);
  return data;
}

const say = (text) => { $('#message').textContent = text; };
const latLng = ([lng, lat]) => ({ lat, lng });

function metres([lng1, lat1], [lng2, lat2]) {
  return map.distance([lat1, lng1], [lat2, lng2]);
}

/** How far the order has come, as an index into the steps shown on the page. */
function stage({ status, dispatch_status: dispatch } = {}) {
  if (status === 'READY') return dispatch === 'ASSIGNED' ? 3 : 2;
  return ['PLACED', 'ACCEPTED', , , 'PICKED_UP', 'DELIVERED'].indexOf(status);
}
const isActive = () => order && !['DELIVERED', 'CANCELLED'].includes(order.state.status);
const isRiding = (rider) => isActive() && rider === order.rider;

function whyNot(rider) {
  if (!rider.isOnline) return 'No, offline';
  if (Date.now() - new Date(rider.lastPingAt) > session.locationTtlSeconds * 1000) return 'No, not seen for 60 seconds';
  if (rider.availableCapacityUnits < 1) return 'No, no free slot';
  return null;
}

function pin(text, className) {
  const el = document.createElement('div');
  el.className = `pin ${className}`;
  el.textContent = text;
  return L.divIcon({ html: el, className: '', iconSize: null, iconAnchor: className === 'place' ? [17, 52] : [17, 17] });
}

function render() {
  const reached = order ? stage(order.state) : -1;
  const delivered = order?.state.status === 'DELIVERED';
  document.querySelectorAll('#steps li').forEach((li, i) => {
    li.classList.toggle('done', i < reached || delivered);
    li.classList.toggle('now', i === reached && !delivered);
    li.querySelector('span').textContent = order?.times[i] ?? '';
  });

  const eta = order?.state.eta_minutes;
  $('#eta').hidden = !eta;
  if (eta) $('#eta strong').textContent = `${eta} min`;

  const next = $('#next');
  next.textContent = !isActive()
    ? order ? 'Place another order' : 'Place order'
    : ['Pay for it', 'Food is ready, find a rider', 'Waiting for a rider to accept', 'Rider on the way', 'Out for delivery'][reached];
  next.disabled = Boolean(order?.busy) || (isActive() && reached > 1);
  $('#cancel').hidden = !isActive() || reached > 3;
  document.querySelectorAll('[data-question]').forEach((button) => { button.disabled = !order || order.asking; });

  riders.sort((a, b) => metres(a.location, session.restaurant) - metres(b.location, session.restaurant));
  const tbody = $('#riders tbody');
  riders.forEach((rider, i) => {
    const reason = whyNot(rider);
    const offer = isActive() && order.offer?.rider === rider ? order.offer : null;
    const cells = rider.row.children;
    rider.row.classList.toggle('assigned', isRiding(rider));
    rider.row.classList.toggle('offered', Boolean(offer));
    cells[1].textContent = `${Math.round(metres(rider.location, session.restaurant))} m`;
    cells[2].textContent = `${rider.availableCapacityUnits} of ${rider.totalCapacityUnits}`;
    setToggle(cells[3].firstChild, rider.isOnline);
    setToggle(cells[4].firstChild, rider.gpsOn);
    rider.accept.hidden = !offer;
    rider.verdict.hidden = Boolean(offer);
    if (offer) {
      const left = Math.max(0, Math.ceil(OFFER_SECONDS - (Date.now() - offer.seenAt) / 1000));
      rider.accept.textContent = `Accept (${left} s left)`;
    }
    rider.verdict.textContent = isRiding(rider) ? 'Delivering your order'
      : reason ?? (order?.missed.has(rider) && isActive() ? 'Already had this offer' : 'Yes');
    rider.verdict.className = reason && !isRiding(rider) ? 'no' : 'yes';

    const [lng, lat] = rider.location;
    const marker = markers.get(rider.riderId).setLatLng([lat, lng]);
    const className = isRiding(rider) || offer ? 'assigned' : reason ? 'off' : '';
    if (marker.shown !== className) {
      marker.setIcon(pin(rider.name[0], className));
      marker.shown = className;
      if (className === 'assigned') marker.getElement().classList.add('moving');
    }
    if (tbody.children[i] !== rider.row) tbody.insertBefore(rider.row, tbody.children[i] ?? null);
  });
}

function setToggle(button, on) {
  button.textContent = on ? 'On' : 'Off';
  button.setAttribute('aria-pressed', on);
}

function buildRow(rider) {
  const row = document.createElement('tr');
  for (let i = 0; i < 6; i++) row.append(document.createElement('td'));
  row.children[0].textContent = rider.name;

  const button = (cell, label, action) => {
    const el = document.createElement('button');
    if (label) el.setAttribute('aria-label', `${rider.name} ${label}`);
    el.addEventListener('click', async () => {
      el.disabled = true;
      await action().catch((error) => say(error.message));
      el.disabled = false;
      render();
    });
    row.children[cell].append(el);
    return el;
  };
  button(3, 'online', async () => {
    const result = await api('PATCH', '/api/riders/me/availability', rider.token, { isOnline: !rider.isOnline });
    rider.isOnline = result.isOnline;
    if (rider.isOnline && rider.gpsOn) await ping(rider);
  });
  button(4, 'GPS', async () => {
    rider.gpsOn = !rider.gpsOn;
    if (rider.gpsOn) await ping(rider);
  });
  rider.verdict = document.createElement('span');
  row.children[5].append(rider.verdict);
  rider.accept = button(5, '', () => accept(rider));
  rider.accept.className = 'offer';
  return row;
}

async function ping(rider) {
  const { received_at: receivedAt } = await api(
    'POST', `/api/riders/${rider.riderId}/location`, rider.token, latLng(rider.location), { quiet: true }
  );
  rider.lastPingAt = receivedAt;
  $('#pings').textContent = ++pings;
}

async function refreshRiders() {
  await Promise.all(riders.map(async (rider) => {
    const profile = await api('GET', '/api/riders/me', rider.token, undefined, { quiet: true });
    rider.availableCapacityUnits = profile.availableCapacityUnits;
  }));
}

/** Follows the order over Server-Sent Events. fetch is used because EventSource cannot send a token. */
async function follow(current) {
  while (order === current && isActive()) {
    try {
      const response = await fetch(`/api/orders/${current.id}/track`, {
        headers: { Authorization: `Bearer ${session.customerToken}` },
        signal: current.stream.signal,
      });
      if (!response.ok) throw new Error(`status ${response.status}`);
      log(`GET /api/orders/${current.id}/track  live stream open`, 'event');
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += value;
        const events = buffer.split('\n\n');
        buffer = events.pop();
        for (const event of events) {
          if (event.startsWith('data: ')) await applyState(current, JSON.parse(event.slice(6)));
        }
      }
    } catch (error) {
      if (current.stream.signal.aborted) return;
      log(`Live stream lost, reconnecting: ${error.message}`, 'error');
    }
    // Every event is the full state, so reconnecting needs no catching up
    await sleep(2000);
  }
}

async function applyState(current, state) {
  if (order !== current) return;
  const before = current.state;
  current.state = state;
  const position = state.rider ? `  rider ${state.rider.lat.toFixed(4)}, ${state.rider.lng.toFixed(4)}  ETA ${state.eta_minutes} min` : '';
  log(`stream  ${state.status}  ${state.dispatch_status}${position}`, 'event');

  const now = stage(state);
  if (now >= 0) current.times[now] ??= clock();
  if (before.status !== state.status || before.dispatch_status !== state.dispatch_status) {
    if (['DELIVERED', 'CANCELLED'].includes(state.status)) {
      current.stream.abort();
      current.offer = null;
    }
    await refreshRiders();
    if (state.status === 'ACCEPTED') say('Payment verified, so the order is accepted. Mark the food ready when you like.');
    if (now === 3) say(`${current.rider?.name ?? 'The rider'} accepted and is on the way to the restaurant.`);
    if (state.status === 'PICKED_UP') say('Food picked up. Map and arrival time update with every rider ping.');
    if (state.status === 'DELIVERED') say('Delivered. The rider has their slot back.');
    if (state.status === 'CANCELLED') say('Order cancelled. Any slot held for it was given back.');
  }
  render();
}

/** What each rider's app does: ask for open offers. */
async function pollOffers() {
  const current = order;
  if (!isActive() || stage(current.state) !== 2 || current.polling) return;
  current.polling = true;
  try {
    let found = null;
    await Promise.all(riders.map(async (rider) => {
      const { offers } = await api('GET', `/api/riders/${rider.riderId}/offers`, rider.token, undefined, { quiet: true });
      const mine = offers.find((offer) => offer.order_id === current.id);
      if (mine) found = { id: mine.offer_id, rider };
    }));
    if (found?.id !== current.offer?.id) {
      if (current.offer) {
        current.missed.add(current.offer.rider);
        log(`Offer to ${current.offer.rider.name} expired`, 'event');
      }
      current.offer = found && { ...found, seenAt: Date.now() };
      if (found) {
        log(`Offer sent to ${found.rider.name}`, 'event');
        say(`${found.rider.name} is the nearest rider who can take it. Accept as ${found.rider.name} in the table, or wait 30 seconds and it moves to the next rider.`);
      }
      await refreshRiders();
    }
    if (current.state.dispatch_status === 'NO_RIDER_AVAILABLE' || (!found && Date.now() - current.readyAt > 6000 && !current.missed.size)) {
      say('No rider can take this order. The worker keeps retrying over a wider area. Turn a rider on to see it recover.');
    }
  } catch (error) {
    log(error.message, 'error');
  }
  current.polling = false;
  render();
}

async function accept(rider) {
  const current = order;
  current.rider = rider; // before the request, because the live stream can report it first
  try {
    await api('POST', `/api/riders/${rider.riderId}/offers/${current.offer.id}/accept`, rider.token);
    current.offer = null;
  } catch (error) {
    current.rider = null;
    throw error;
  }
}

const setStatus = (token, status) => api('POST', `/api/orders/${order.id}/status`, token, { status });

/** Move the rider one ping closer, and pick up or deliver on arrival. */
async function ride() {
  const current = order;
  const rider = isActive() && current.rider;
  const now = rider && stage(current.state);
  if (!rider || now < 3 || current.riding || !rider.gpsOn) return;
  current.riding = true;
  try {
    const target = now === 3 ? session.restaurant : session.destination;
    if (current.leg !== now) {
      current.leg = now;
      current.step = target.map((value, i) => (value - rider.location[i]) / LEG_PINGS);
      current.pingsLeft = LEG_PINGS;
    }
    if (current.pingsLeft > 0) {
      current.pingsLeft--;
      rider.location = current.pingsLeft === 0 ? [...target] : rider.location.map((v, i) => v + current.step[i]);
      await ping(rider);
    } else {
      await setStatus(rider.token, now === 3 ? 'PICKED_UP' : 'DELIVERED');
    }
  } catch (error) {
    log(error.message, 'error');
  } finally {
    current.riding = false;
    render();
  }
}

function pingIdleRiders() {
  for (const rider of riders) {
    if (rider.isOnline && rider.gpsOn && !(isRiding(rider) && stage(order.state) >= 3)) ping(rider).catch(() => {});
  }
  render();
}

async function placeOrder() {
  const created = await api('POST', '/api/orders', session.customerToken, {
    restaurant_id: session.restaurantId,
    items: MENU,
    delivery_location: latLng(session.destination),
  }, { headers: { 'Idempotency-Key': crypto.randomUUID() } });
  order = { id: created.id, state: created, times: [clock()], missed: new Set(), stream: new AbortController() };
  say(`Order placed for ₹${created.total / 100}. It cannot be accepted until the payment is verified.`);
  $('#answer').textContent = 'Pick a question.';
  $('#evidence').textContent = '';
  follow(order);
}

async function pay() {
  const { body, signature } = await api('POST', '/api/demo/payment', session.customerToken, { order_id: order.id }, { quiet: true });
  await api('POST', '/api/payments/webhook', null, body, { headers: { 'X-Signature': signature } });
}

async function markReady() {
  order.readyAt = Date.now();
  await setStatus(session.restaurantToken, 'READY');
  say('The API answered straight away. A separate worker is now looking for the nearest free rider.');
}

async function guarded(action) {
  if (order) order.busy = true;
  $('#next').disabled = true;
  try {
    await action();
  } catch (error) {
    say(error.message);
  }
  if (order) order.busy = false;
  render();
}

async function ask(question) {
  const current = order;
  current.asking = true;
  $('#answer').textContent = 'Checking…';
  $('#evidence').textContent = '';
  render();
  try {
    const { answer, source, tools_called: tools, delay } = await api('POST', '/api/support/ask', session.customerToken, { order_id: current.id, question });
    $('#answer').textContent = answer;
    $('#evidence').textContent = `${source === 'ai' ? 'Written by AI' : 'Built from recorded data'}. Looked up: ${tools.join(', ')}. Delay reason: ${delay.reason}.`;
  } catch (error) {
    $('#answer').textContent = error.message;
  }
  current.asking = false;
  render();
}

async function runRace() {
  const button = $('#race');
  button.disabled = true;
  button.textContent = 'Racing…';
  const show = (id, ok, text) => {
    $(id).className = ok ? 'pass' : 'fail';
    $(id).textContent = `${ok ? 'Passed' : 'Failed'}: ${text}`;
  };
  try {
    const { sameOrder: a, lastSlot: b } = await api('POST', '/api/demo/race', session.customerToken);
    show('#race-same', a.offers === 1 && a.capacityAfter === 9,
      `${a.offers} offer from ${a.attempts} attempts, free slots went from ${a.capacityBefore} to ${a.capacityAfter}`);
    show('#race-slot', b.offers === 1 && b.capacityAfter === 0,
      `${b.offers} of ${b.orders} orders offered, free slots went from ${b.capacityBefore} to ${b.capacityAfter}`);
  } catch (error) {
    $('#race-same').className = 'fail';
    $('#race-same').textContent = `Could not run: ${error.message}`;
  }
  button.disabled = false;
  button.textContent = 'Run it again';
}

async function checkHealth() {
  const pill = $('#health');
  const ok = await fetch('/health/ready').then((r) => r.ok, () => false);
  pill.textContent = ok ? 'Database and queue online' : 'Backend not ready';
  pill.className = `pill ${ok ? 'ok' : 'bad'}`;
}

function drawMap() {
  const [lng, lat] = session.restaurant;
  map = L.map('map', { scrollWheelZoom: false }).setView([lat, lng], 14);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  }).addTo(map);
  const place = ([x, y], text) => L.marker([y, x], { icon: pin(text, 'place'), alt: text }).addTo(map);
  place(session.restaurant, 'Restaurant');
  place(session.destination, 'You');
  for (const rider of riders) {
    const [x, y] = rider.location;
    markers.set(rider.riderId, L.marker([y, x], { alt: rider.name, title: rider.name, icon: pin(rider.name[0], ''), zIndexOffset: 500 }).addTo(map));
  }
  map.fitBounds([...riders.map((r) => r.location), session.restaurant, session.destination].map(([x, y]) => [y, x]), { padding: [40, 40] });
  // A gliding marker would drift behind the map while it zooms
  map.on('zoomstart', () => document.querySelectorAll('.moving').forEach((el) => el.classList.remove('moving')));
  map.on('zoomend', () => markers.forEach((m) => m.shown === 'assigned' && m.getElement().classList.add('moving')));
}

async function start() {
  checkHealth();
  setInterval(checkHealth, 30000);
  try {
    session = await api('POST', '/api/demo/session');
  } catch (error) {
    say(`${error.message}. Reload the page to try again.`);
    $('#city').textContent = '';
    return;
  }
  riders = session.riders;
  riders.forEach((rider) => { rider.row = buildRow(rider); });
  $('#city').textContent = `Dispatch and live tracking, running in ${session.city}`;
  say('Place an order, then play the restaurant and the riders too.');
  drawMap();
  $('#next').addEventListener('click', () =>
    guarded(!isActive() ? placeOrder : order.state.status === 'PLACED' ? pay : markReady));
  // Once the food is ready, only the restaurant may cancel
  $('#cancel').addEventListener('click', () =>
    guarded(() => setStatus(order.state.status === 'READY' ? session.restaurantToken : session.customerToken, 'CANCELLED')));
  document.querySelectorAll('[data-question]').forEach((button) =>
    button.addEventListener('click', () => ask(button.dataset.question)));
  $('#race').addEventListener('click', runRace);
  $('#race').disabled = false;
  render();
  setInterval(pingIdleRiders, 5000);
  setInterval(ride, 3000);
  setInterval(pollOffers, 1000);
}

start();
