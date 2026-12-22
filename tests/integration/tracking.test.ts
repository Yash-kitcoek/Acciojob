import { createServer } from 'http';
import { AddressInfo } from 'net';
import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach } from 'vitest';
import { io, Socket } from 'socket.io-client';
import request from 'supertest';
import { createApp } from '../../src/app';
import { trackingGateway } from '../../src/modules/tracking/tracking.gateway';
import { trackingService } from '../../src/modules/tracking/tracking.service';
import { clearDatabase, createOrder, createRider, dispatchAndAccept, token } from '../helpers';

const app = createApp();
const server = createServer(app);
const sockets: Socket[] = [];

function connect(bearer?: string): Socket {
  const { port } = server.address() as AddressInfo;
  const socket = io(`http://localhost:${port}`, {
    auth: { token: bearer },
    transports: ['websocket'],
    reconnection: false,
  });
  sockets.push(socket);
  return socket;
}

function next<T = any>(socket: Socket, event: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`No ${event} event`)), 5000);
    socket.once(event, (data: T) => {
      clearTimeout(timer);
      resolve(data);
    });
  });
}

function ping(riderId: string, body: object) {
  return request(app)
    .post(`/api/riders/${riderId}/location`)
    .set('Authorization', `Bearer ${token('rider', riderId)}`)
    .send(body);
}

describe('Live tracking', () => {
  beforeAll(async () => {
    trackingGateway.initialize(server);
    await new Promise<void>((resolve) => server.listen(0, resolve));
  });
  beforeEach(clearDatabase);
  afterEach(() => sockets.splice(0).forEach((socket) => socket.disconnect()));
  afterAll(() => trackingGateway.close());

  it('sends assignment, location and status updates to the customer', async () => {
    const rider = await createRider();
    const order = await createOrder();
    const socket = connect(token('customer', 'customer-1'));
    socket.emit('track-order', order.id);
    await next(socket, 'tracking-started');

    const assigned = next(socket, 'order.status.updated');
    await dispatchAndAccept(order.id);
    expect(await assigned).toEqual({ orderId: order.id, status: 'ASSIGNED' });

    const moved = next(socket, 'rider.location.updated');
    expect((await ping(rider.id, { lat: 18.525, lng: 73.86 })).status).toBe(200);
    expect(await moved).toMatchObject({
      orderId: order.id,
      location: { lat: 18.525, lng: 73.86 },
      orderStatus: 'READY',
      etaMinutes: expect.any(Number),
    });

    const pickedUp = next(socket, 'order.status.updated');
    await request(app)
      .post(`/api/orders/${order.id}/status`)
      .set('Authorization', `Bearer ${token('rider', rider.id)}`)
      .send({ status: 'PICKED_UP' });
    expect(await pickedUp).toEqual({ orderId: order.id, status: 'PICKED_UP' });
  });

  it('refuses invalid tokens and other customers', async () => {
    await next(connect('not-a-token'), 'connect_error');

    const order = await createOrder();
    const other = connect(token('customer', 'someone-else'));
    other.emit('track-order', order.id);
    expect(await next(other, 'error')).toEqual({ message: 'You can only track your own orders' });

    const snapshot = await request(app)
      .get(`/api/tracking/${order.id}`)
      .set('Authorization', `Bearer ${token('customer', 'someone-else')}`);
    expect(snapshot.status).toBe(403);
  });

  it('calculates ETA from distance, buffer and minimum', () => {
    // 0.1 degrees of latitude is 11.12 km: 34 minutes at 20 km/h, plus 3 buffer
    expect(trackingService.calculateETA([73.85, 18.5], [73.85, 18.6])).toBe(37);
    expect(trackingService.calculateETA([73.85, 18.5], [73.85, 18.5])).toBe(5);
  });
});
