import { readFileSync } from 'fs';
import { describe, it, expect, vi, afterEach } from 'vitest';
import mongoose from 'mongoose';
import request from 'supertest';
import { seed, seedRefusal } from '../../scripts/seed';
import { createApp } from '../../src/app';
import { connectDatabase } from '../../src/config/database';
import { env, envSchema } from '../../src/config/env';
import { configReport } from '../../src/config/report';
import { Order } from '../../src/modules/orders/order.model';
import { Rider } from '../../src/modules/riders/rider.model';
import { clearDatabase, createOrder, createRider } from '../helpers';

afterEach(() => { vi.restoreAllMocks(); });

describe('Starting up', () => {
  it('refuses a database without transactions, and is not ready on one', async () => {
    vi.spyOn(mongoose.connection.db!, 'command').mockResolvedValue({ ok: 1 }); // no setName
    await expect(connectDatabase()).rejects.toThrow('replica set');
    const { status, body } = await request(createApp()).get('/health/ready');
    expect([status, body.checks.database]).toEqual([503, 'error']);
  });

  it('refuses to start when an index cannot be created', async () => {
    vi.spyOn(Order, 'init').mockRejectedValue(new Error('E11000'));
    await expect(connectDatabase()).rejects.toThrow('E11000');
  });

  it('creates the unique indexes that keep orders safe', async () => {
    await connectDatabase();
    const unique = async (name: string) =>
      (await mongoose.models[name].listIndexes()).filter((i) => i.unique).map((i) => Object.keys(i.key).join());
    expect(await unique('Offer')).toEqual(['orderId']);
    expect(await unique('Assignment')).toEqual(['orderId']);
    expect(await unique('PaymentEvent')).toEqual(['providerEventId']);
    expect(await unique('IdempotencyRecord')).toEqual(['customerId,key']);
  });
});

describe('Settings', () => {
  it('refuses numbers that would break dispatch', () => {
    const problems = (overrides: object) =>
      envSchema.safeParse({ ...process.env, ...overrides }).error?.issues.map((i) => i.path[0]) ?? [];
    expect(problems({})).toEqual([]);
    for (const name of ['OFFER_TTL_SECONDS', 'LOCATION_TTL_SECONDS', 'WORKER_CONCURRENCY', 'ETA_ASSUMED_SPEED_KMPH', 'RATE_LIMIT_MAX_REQUESTS']) {
      for (const value of ['0', '-5', 'abc', '']) expect(problems({ [name]: value })).toEqual([name]);
    }
    expect(problems({ DISPATCH_INITIAL_RADIUS_METERS: '20000' })).toEqual(['DISPATCH_MAX_RADIUS_METERS']);
  });
});

describe('Configuration report', () => {
  const secrets = {
    MONGODB_URI: 'mongodb://user:private-1@host/x',
    REDIS_URL: 'redis://:private-2@host',
    JWT_SECRET: 'private-3-that-is-at-least-32-characters',
    PAYMENT_WEBHOOK_SECRET: 'private-4-webhook-secret',
    SUPPORT_AI_API_KEY: 'private-5',
  };
  const report = (overrides: Record<string, string> = {}) => {
    const raw = { ...secrets, ENABLE_EVAL_ACTORS: 'true', ...overrides };
    return configReport(raw, envSchema.parse(raw));
  };
  const line = (name: string, overrides = {}) => report(overrides).find((l) => l.name === name);

  it('never contains a secret', () => {
    expect(JSON.stringify(report())).not.toContain('private');
    expect(report().filter((l) => l.note?.startsWith('secret')).map((l) => l.name).sort()).toEqual(Object.keys(secrets).sort());
  });

  it('reports what is missing or differs from the brief', () => {
    expect(report().filter((l) => ['MISSING', 'MISMATCH'].includes(l.state))).toEqual([]);
    expect(line('SUPPORT_AI_API_KEY', { SUPPORT_AI_API_KEY: '' })!.state).toBe('MISSING');
    for (const wrong of [{ ENABLE_BATCHING: 'true' }, { ENABLE_EVAL_ACTORS: 'false' }, { OFFER_TTL_SECONDS: '45' }, { LOCATION_TTL_SECONDS: '90' }]) {
      const [name] = Object.keys(wrong);
      expect(line(name, wrong)!.state).toBe('MISMATCH');
    }
  });

  it('matches render.yaml, where "false" switches batching off', () => {
    const yaml = readFileSync('render.yaml', 'utf8');
    const values = Object.fromEntries([...yaml.matchAll(/- key: (\w+)\r?\n\s+value: "?([^"\s]+)/g)].map((m) => [m[1], m[2]]));
    expect(values).toMatchObject({ ENABLE_BATCHING: 'false', ENABLE_EVAL_ACTORS: 'true', LOCATION_TTL_SECONDS: '60', OFFER_TTL_SECONDS: '30' });
    expect(report(values).filter((l) => l.state === 'MISMATCH')).toEqual([]);
    expect(envSchema.safeParse({ ...secrets, ENABLE_BATCHING: 'no' }).success).toBe(false);
  });
});

describe('Seed script', () => {
  it('runs only against a database on this computer', () => {
    expect(seedRefusal('development', env.MONGODB_URI)).toBeNull();
    expect(seedRefusal('development', 'mongodb://user:pw@127.0.0.1:27017/x')).toBeNull();
    expect(seedRefusal('production', env.MONGODB_URI)).toContain('production');
    for (const uri of ['mongodb+srv://u:p@cluster.mongodb.net/x', 'mongodb://localhost,db.example.com/x', 'mongodb://localhost@evil.example/x']) {
      expect(seedRefusal('development', uri)).toContain('not on this computer');
    }
  });

  it('can run twice and leaves other records alone', async () => {
    await clearDatabase();
    const [order, rider] = [await createOrder(), await createRider()];
    await seed();
    await seed();
    expect(await Rider.countDocuments()).toBe(4);
    expect(await Order.countDocuments()).toBe(2);
    expect(await Order.exists({ _id: order.id })).toBeTruthy();
    expect(await Rider.exists({ _id: rider.id })).toBeTruthy();
  });
});
