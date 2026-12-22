/* Every marker, status and number on this page comes from the public API and WebSocket.
   The page plays all three apps: customer, restaurant and riders. */
'use strict';

const $ = (selector) => document.querySelector(selector);
const STEPS = ['CREATED', 'READY_FOR_DISPATCH', 'ASSIGNED', 'PICKED_UP', 'DELIVERED'];
const LEG_PINGS = 8; // pings per leg: about 24 seconds, faster than real riding

let session, riders, map, socket;
let order = null;
let pings = 0;
const markers = new Map();

function log(text, kind = '') {
  const line = document.createElement('li');
  line.className = kind;
  line.textContent = `${new Date().toLocaleTimeString('en-GB')}  ${text}`;
  const list = $('#log ol');
  list.prepend(line);
  while (list.children.length > 80) list.lastChild.remove();
}

async function api(method, path, token, body, quiet = false) {
  const startedAt = performance.now();
  const response = await fetch(path, {
    method,
    headers: {
      ...(token && { Authorization: `Bearer ${token}` }),
      ...(body && { 'Content-Type': 'application/json' }),
    },
    body: body && JSON.stringify(body),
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

function metres([lng1, lat1], [lng2, lat2]) {
  return map.distance([lat1, lng1], [lat2, lng2]);
}

const units = () => order?.units ?? Number($('#units').value);
const isActive = () => ['CREATED', 'READY_FOR_DISPATCH', 'ASSIGNED', 'PICKED_UP'].includes(order?.status);
const isAssigned = (rider) =>
  rider.riderId === order?.riderId && ['ASSIGNED', 'PICKED_UP'].includes(order.status);

function whyNot(rider) {
  if (!rider.isOnline) return 'No, offline';
  if (Date.now() - new Date(rider.lastPingAt) > session.locationTtlSeconds * 1000) return 'No, GPS is stale';
  if (rider.availableCapacityUnits < units()) return 'No, not enough room';
  return null;
}

function pin(text, className) {
  const el = document.createElement('div');
  el.className = `pin ${className}`;
  el.textContent = text;
  return L.divIcon({ html: el, className: '', iconSize: null, iconAnchor: className === 'place' ? [17, 52] : [17, 17] });
}

function render() {
  const reached = STEPS.indexOf(order?.status);
  document.querySelectorAll('#steps li').forEach((li, i) => {
    li.classList.toggle('done', i < reached || order?.status === 'DELIVERED');
    li.classList.toggle('now', i === reached && order.status !== 'DELIVERED');
    li.querySelector('span').textContent = order?.times[STEPS[i]] ?? '';
  });

  const tracking = ['ASSIGNED', 'PICKED_UP'].includes(order?.status) && order.eta;
  $('#eta').hidden = !tracking;
  if (tracking) $('#eta strong').textContent = `${order.eta} min`;

  const next = $('#next');
  next.textContent = !isActive()
    ? order ? 'Place another order' : 'Place order'
    : order.status === 'CREATED' ? 'Food is ready, find a rider'
    : order.status === 'READY_FOR_DISPATCH' ? 'Finding a rider…' : 'Delivery in progress';
  next.disabled = Boolean(order?.busy) || (isActive() && order.status !== 'CREATED');
  $('#units-label').hidden = isActive();
  $('#cancel').hidden = !['CREATED', 'READY_FOR_DISPATCH', 'ASSIGNED'].includes(order?.status);

  riders.sort((a, b) => metres(a.location, session.restaurant) - metres(b.location, session.restaurant));
  const pick = riders.find((rider) => !whyNot(rider));
  for (const rider of riders) {
    const reason = whyNot(rider);
    const cells = rider.row.children;
    rider.row.classList.toggle('assigned', isAssigned(rider));
    cells[1].textContent = `${Math.round(metres(rider.location, session.restaurant))} m`;
    cells[2].textContent = `${rider.availableCapacityUnits} of ${rider.totalCapacityUnits}`;
    setToggle(cells[3].firstChild, rider.isOnline);
    setToggle(cells[4].firstChild, rider.gpsOn);
    cells[5].textContent = isAssigned(rider) ? 'Delivering your order' : reason ?? (rider === pick ? 'Yes, nearest' : 'Yes');
    cells[5].className = reason && !isAssigned(rider) ? 'no' : 'yes';

    const [lng, lat] = rider.location;
    const marker = markers.get(rider.riderId).setLatLng([lat, lng]);
    const className = isAssigned(rider) ? 'assigned' : reason ? 'off' : '';
    if (marker.shown !== className) {
      marker.setIcon(pin(rider.name[0], className));
      marker.shown = className;
      if (className === 'assigned') marker.getElement().classList.add('moving');
    }
    if (!rider.row.parentNode || rider.row !== $('#riders tbody').children[riders.indexOf(rider)]) {
      const focused = document.activeElement;
      $('#riders tbody').insertBefore(rider.row, $('#riders tbody').children[riders.indexOf(rider)] ?? null);
      if (rider.row.contains(focused)) focused.focus();
    }
  }
}

function setToggle(button, on) {
  button.textContent = on ? 'On' : 'Off';
  button.setAttribute('aria-pressed', on);
}

function buildRow(rider) {
  const row = document.createElement('tr');
  for (let i = 0; i < 6; i++) row.append(document.createElement('td'));
  row.children[0].textContent = rider.name;

  const toggle = (cell, label, action) => {
    const button = document.createElement('button');
    button.setAttribute('aria-label', `${rider.name} ${label}`);
    button.addEventListener('click', async () => {
      button.disabled = true;
      await action().catch((error) => say(error.message));
      button.disabled = false;
      render();
    });
    row.children[cell].append(button);
  };
  toggle(3, 'online', async () => {
    const result = await api('PATCH', '/api/riders/me/availability', rider.token, { isOnline: !rider.isOnline });
    rider.isOnline = result.isOnline;
    if (rider.isOnline && rider.gpsOn) await ping(rider);
  });
  toggle(4, 'GPS', async () => {
    rider.gpsOn = !rider.gpsOn;
    if (rider.gpsOn) await ping(rider);
  });
  return row;
}

async function ping(rider) {
  const [longitude, latitude] = rider.location;
  const { receivedAt } = await api('POST', '/api/riders/me/location', rider.token, { latitude, longitude }, true);
  rider.lastPingAt = receivedAt;
  $('#pings').textContent = ++pings;
}

/** Move the assigned rider one ping closer, and pick up or deliver on arrival. */
async function ride() {
  const rider = order && riders.find(isAssigned);
  if (!rider || order.riding || !rider.gpsOn) return;
  const current = order;
  current.riding = true;
  try {
    const target = current.status === 'ASSIGNED' ? session.restaurant : session.destination;
    if (current.legStatus !== current.status) {
      current.legStatus = current.status;
      current.step = target.map((value, i) => (value - rider.location[i]) / LEG_PINGS);
      current.pingsLeft = LEG_PINGS;
    }
    if (current.pingsLeft > 0) {
      current.pingsLeft--;
      rider.location = current.pingsLeft === 0 ? [...target] : rider.location.map((v, i) => v + current.step[i]);
      await ping(rider);
    } else {
      const action = current.status === 'ASSIGNED' ? 'pickup' : 'deliver';
      await api('POST', `/api/orders/${current.id}/${action}`, rider.token);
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
    if (rider.isOnline && rider.gpsOn && !isAssigned(rider)) ping(rider).catch(() => {});
  }
  render();
}

async function refreshRider(rider) {
  const profile = await api('GET', '/api/riders/me', rider.token, undefined, true);
  rider.availableCapacityUnits = profile.availableCapacityUnits;
}

/** Statuses can arrive twice (event and snapshot) or late, so only ever move forward. */
async function applyStatus(status) {
  if (!order || !isActive()) return;
  if (status !== 'CANCELLED' && STEPS.indexOf(status) <= STEPS.indexOf(order.status)) return;
  const current = order;
  current.status = status;
  const now = performance.now();

  if (status === 'READY_FOR_DISPATCH') {
    current.readyAt ??= now;
    current.times[status] = 'queued';
    say('The API answered straight away. A separate worker is now looking for the nearest free rider.');
  } else {
    current.times[status] = new Date().toLocaleTimeString('en-GB');
  }
  if (status === 'ASSIGNED') {
    const { assignedRiderId } = await api('GET', `/api/orders/${current.id}`, session.customerToken);
    current.riderId = assignedRiderId;
    current.times[status] = `${((now - current.readyAt) / 1000).toFixed(1)} s after ready`;
    say(`${riders.find((r) => r.riderId === assignedRiderId).name} is the nearest rider who can take it, and is on the way to the restaurant.`);
  }
  if (status === 'PICKED_UP') say('Food picked up. The map and arrival time update with every rider ping.');
  if (status === 'DELIVERED') say('Delivered. The rider has their room back.');
  if (status === 'CANCELLED') say('Order cancelled. Any room held for it was given back.');

  const rider = riders.find((r) => r.riderId === current.riderId);
  if (rider) await refreshRider(rider);
  render();
}

async function placeOrder() {
  const size = Number($('#units').value);
  const point = (coordinates) => ({ type: 'Point', coordinates });
  const { orderId } = await api('POST', '/api/orders', session.customerToken, {
    restaurantLocation: point(session.restaurant),
    deliveryLocation: point(session.destination),
    capacityUnits: size,
  });
  order = { id: orderId, units: size, status: 'CREATED', times: { CREATED: new Date().toLocaleTimeString('en-GB') } };
  socket.emit('track-order', orderId);
  say('The restaurant is cooking. Mark the food ready to start dispatch.');
}

async function markReady() {
  order.readyAt = performance.now();
  const { status } = await api('POST', `/api/orders/${order.id}/ready`, session.restaurantToken);
  const current = order;
  await applyStatus(status);
  setTimeout(() => {
    if (order === current && current.status === 'READY_FOR_DISPATCH') {
      say('No rider can take this order yet. The worker keeps retrying over a wider area. Turn a rider on to see it recover.');
    }
  }, 6000);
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
    show('#race-same', a.assignments === 1 && a.capacityAfter === 9,
      `${a.assignments} assignment from ${a.attempts} attempts, room went from ${a.capacityBefore} to ${a.capacityAfter}`);
    show('#race-slot', b.assignments === 1 && b.capacityAfter === 1,
      `${b.assignments} of ${b.orders} orders assigned, room went from ${b.capacityBefore} to ${b.capacityAfter}`);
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

function connectSocket() {
  socket = io({ auth: { token: session.customerToken } });
  socket.on('connect', async () => {
    log('WebSocket connected', 'event');
    if (!isActive()) return;
    // Events sent while disconnected are gone, so catch up from the snapshot
    socket.emit('track-order', order.id);
    const snapshot = await api('GET', `/api/tracking/${order.id}`, session.customerToken);
    await applyStatus(snapshot.status);
  });
  socket.on('disconnect', () => log('WebSocket disconnected, reconnecting', 'error'));
  socket.on('error', ({ message }) => log(message, 'error'));
  socket.on('order.status.updated', (event) => {
    log(`event order.status.updated  ${event.status}`, 'event');
    if (event.orderId === order?.id) applyStatus(event.status).catch((error) => say(error.message));
  });
  socket.on('rider.location.updated', (event) => {
    log(`event rider.location.updated  ${event.location.lat.toFixed(4)}, ${event.location.lng.toFixed(4)}  ETA ${event.etaMinutes} min`, 'event');
    if (event.orderId !== order?.id) return;
    order.eta = event.etaMinutes;
    render();
  });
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
  say('Place an order, then watch the backend choose a rider.');
  drawMap();
  connectSocket();
  $('#next').addEventListener('click', () => guarded(order?.status === 'CREATED' ? markReady : placeOrder));
  $('#cancel').addEventListener('click', () => guarded(async () => {
    const { status } = await api('POST', `/api/orders/${order.id}/cancel`, session.customerToken);
    await applyStatus(status);
  }));
  $('#units').addEventListener('change', render);
  $('#race').addEventListener('click', runRace);
  $('#race').disabled = false;
  render();
  setInterval(pingIdleRiders, 5000);
  setInterval(ride, 3000);
}

start();
