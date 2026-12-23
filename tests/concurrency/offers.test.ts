import { describe, it, expect, beforeEach, vi } from 'vitest';
import { Assignment } from '../../src/modules/dispatch/assignment.model';
import { Offer } from '../../src/modules/dispatch/offer.model';
import { offerService } from '../../src/modules/dispatch/offer.service';
import { Order } from '../../src/modules/orders/order.model';
import { orderService } from '../../src/modules/orders/order.service';
import { Rider } from '../../src/modules/riders/rider.model';
import { NearbyRider, riderService } from '../../src/modules/riders/rider.service';
import { OfferStatus, OrderStatus } from '../../src/shared/types';
import { clearDatabase, createOrder, createRider } from '../helpers';

const free = async (riderId: string) => (await Rider.findById(riderId))!.availableCapacityUnits;
const times = <T>(count: number, run: () => Promise<T>) =>
  Promise.allSettled(Array.from({ length: count }, run));
const succeeded = (results: PromiseSettledResult<unknown>[]) =>
  results.filter((r) => r.status === 'fulfilled').length;

describe('Offer races', () => {
  beforeEach(clearDatabase);

  it('creates one offer when 100 workers dispatch the same order', async () => {
    const riders = await Promise.all([createRider(), createRider(), createRider()]);
    const order = await createOrder();

    expect(succeeded(await times(100, () => offerService.dispatchOrder(order.id)))).toBe(100);

    expect(await Offer.countDocuments({ orderId: order.id })).toBe(1);
    const slots = await Promise.all(riders.map((r) => free(r.id)));
    expect(slots.reduce((a, b) => a + b)).toBe(14); // 15 slots, one reserved
  });

  it('never offers more orders than a rider has slots', async () => {
    const rider = await createRider({ totalCapacityUnits: 2, availableCapacityUnits: 2 });
    const orders = await Promise.all(Array.from({ length: 10 }, () => createOrder()));

    await Promise.all(orders.map((o) => offerService.dispatchOrder(o.id)));

    expect(await Offer.countDocuments({ riderId: rider.id })).toBe(2);
    expect(await free(rider.id)).toBe(0);
  });

  it('accepts an offer once when 50 requests arrive together', async () => {
    const rider = await createRider();
    const order = await createOrder();
    const { offer } = await offerService.dispatchOrder(order.id);

    expect(succeeded(await times(50, () => offerService.acceptOffer(offer!.id, rider.id)))).toBe(1);

    expect(await Assignment.countDocuments({ orderId: order.id })).toBe(1);
    expect(await free(rider.id)).toBe(4);
  });

  it('has one winner when accept and expiry run at the deadline', async () => {
    const winners = new Set<string>();
    for (let i = 0; i < 25; i++) {
      await clearDatabase();
      const rider = await createRider();
      const order = await createOrder();
      const { offer } = await offerService.dispatchOrder(order.id);
      const deadline = Date.now() + 15;
      await Offer.updateOne({ _id: offer!.id }, { expiresAt: new Date(deadline) });
      while (Date.now() < deadline - 3) await new Promise((r) => setTimeout(r, 1));

      const [accept] = await Promise.allSettled([
        offerService.acceptOffer(offer!.id, rider.id),
        ...Array.from({ length: 8 }, async (_, n) => {
          await new Promise((r) => setTimeout(r, n));
          return offerService.expireOverdueOffers();
        }),
      ]);
      await offerService.expireOverdueOffers();

      const won = accept.status === 'fulfilled';
      winners.add(won ? 'accept' : 'expiry');
      expect((await Offer.findById(offer!.id))!.status).toBe(won ? 'ACCEPTED' : 'EXPIRED');
      expect((await Order.findById(order.id))!.assignedRiderId ?? null).toBe(won ? rider.id : null);
      expect(await Assignment.countDocuments()).toBe(won ? 1 : 0);
      expect(await free(rider.id)).toBe(won ? 4 : 5);
    }
    console.log('Deadline race winners seen:', [...winners].join(', '));
  });

  it('releases a slot once when expiry races with cancel', async () => {
    for (let i = 0; i < 15; i++) {
      await clearDatabase();
      const rider = await createRider();
      const order = await createOrder();
      const { offer } = await offerService.dispatchOrder(order.id);
      await Offer.updateOne({ _id: offer!.id }, { expiresAt: new Date(Date.now() - 1) });
      await Promise.all([
        offerService.expireOverdueOffers(),
        orderService.updateStatus(order.id, OrderStatus.CANCELLED, { userId: 'a', role: 'admin' }),
      ]);
      expect(['EXPIRED', 'CANCELLED']).toContain((await Offer.findById(offer!.id))!.status);
      expect((await Order.findById(order.id))!.status).toBe('CANCELLED');
      expect(await free(rider.id)).toBe(5);
    }
  });

  it('has one winner when going offline races with dispatch and accept', async () => {
    const winners = new Set<string>();
    for (let i = 0; i < 25; i++) {
      await clearDatabase();
      const rider = await createRider();
      const order = await createOrder();
      const act = async () => {
        const { offer } = await offerService.dispatchOrder(order.id);
        if (i % 2) await new Promise((r) => setTimeout(r, i / 3));
        if (offer) await offerService.acceptOffer(offer.id, rider.id);
      };
      const off = async () => {
        await new Promise((r) => setTimeout(r, i));
        await offerService.takeRiderOffline(rider.id);
      };
      await Promise.allSettled([act(), off()]);

      const assigned = await Assignment.countDocuments();
      winners.add(assigned ? 'accept' : 'offline');
      expect(await Offer.countDocuments({ status: OfferStatus.PENDING })).toBe(0);
      expect((await Order.findById(order.id))!.assignedRiderId ?? null).toBe(assigned ? rider.id : null);
      expect(await free(rider.id)).toBe(assigned ? 4 : 5);
    }
    console.log('Offline race winners seen:', [...winners].join(', '));
  });

  it('gives the slot back when the order is cancelled between the search and the offer', async () => {
    const rider = await createRider();
    const order = await createOrder();
    const search = vi.spyOn(riderService, 'findNearbyEligibleRiders').mockImplementationOnce(async () => {
      await orderService.updateStatus(order.id, OrderStatus.CANCELLED, { userId: 'a', role: 'admin' });
      return [{ id: rider.id, distanceMeters: 1 } as NearbyRider];
    });
    const { offer, reason } = await offerService.dispatchOrder(order.id);
    search.mockRestore();
    expect([offer, reason]).toEqual([undefined, 'Order no longer needs a rider']);
    expect(await Offer.countDocuments()).toBe(0);
    expect(await free(rider.id)).toBe(5);
  });

  it('does nothing when a job runs again after its offer was saved', async () => {
    const rider = await createRider();
    const order = await createOrder();
    const { offer } = await offerService.dispatchOrder(order.id);
    expect((await offerService.dispatchOrder(order.id)).offer).toBeUndefined();
    await offerService.acceptOffer(offer!.id, rider.id);
    expect((await offerService.dispatchOrder(order.id)).offer).toBeUndefined();
    expect(await free(rider.id)).toBe(4);
  });

  it('releases a slot once when 20 workers expire the same offer', async () => {
    const rider = await createRider();
    const order = await createOrder();
    const { offer } = await offerService.dispatchOrder(order.id);
    await Offer.updateOne({ _id: offer!.id }, { expiresAt: new Date(Date.now() - 1) });

    await times(20, () => offerService.expireOverdueOffers());

    expect(await free(rider.id)).toBe(5);
  });

  it('stays consistent when cancel races with dispatch and accept', async () => {
    for (let i = 0; i < 15; i++) {
      await clearDatabase();
      const rider = await createRider();
      const order = await createOrder();
      const dispatchAndAccept = async () => {
        const { offer } = await offerService.dispatchOrder(order.id);
        if (offer) await offerService.acceptOffer(offer.id, rider.id);
      };
      await Promise.allSettled([
        dispatchAndAccept(),
        orderService.updateStatus(order.id, OrderStatus.CANCELLED, { userId: 'a', role: 'admin' }),
      ]);

      expect((await Order.findById(order.id))!.status).toBe('CANCELLED');
      expect(await Offer.countDocuments({ status: OfferStatus.PENDING })).toBe(0);
      expect(await free(rider.id)).toBe(5);
    }
  });
});
