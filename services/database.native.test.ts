import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { SQLInputValue } from 'node:sqlite';

jest.mock('expo-document-picker', () => ({}));
jest.mock('expo-file-system', () => ({}));
jest.mock('expo-file-system/legacy', () => ({}));
jest.mock('expo-sharing', () => ({}));
jest.mock('react-native', () => ({}));
jest.mock('expo-sqlite', () => ({ openDatabaseAsync: () => mockDatabase }));

const sqlite = process.getBuiltinModule?.('node:sqlite') as typeof import('node:sqlite') | undefined;
let db: import('node:sqlite').DatabaseSync;
const mockDatabase = {
  execAsync: async (sql: string) => db.exec(sql),
  getAllAsync: async (sql: string, ...args: SQLInputValue[]) => db.prepare(sql).all(...args),
  getFirstAsync: async (sql: string, ...args: SQLInputValue[]) => db.prepare(sql).get(...args),
  runAsync: async (sql: string, ...args: SQLInputValue[]) => db.prepare(sql).run(...args),
  withExclusiveTransactionAsync: jest.fn(async (action: (database: unknown) => Promise<void>) => {
    await action(mockDatabase);
  }),
};

const open = async () => {
  jest.resetModules();
  const service = jest.requireActual<typeof import('./database.native')>('./database.native');
  await service.initDatabase();
  return service;
};

(sqlite ? describe : describe.skip)('native database startup', () => {
  beforeEach(() => {
    db = new sqlite!.DatabaseSync(':memory:');
  });

  afterEach(() => db.close());

  it('moves only duplicate-day meals once and keeps unchanged meals out of subsequent syncs', async () => {
    await open();
    db.exec(`
      DROP INDEX idx_daily_logs_unique_date;
      INSERT INTO diets(sync_id, name) VALUES ('diet', 'Test');
      INSERT INTO daily_logs(sync_id, diet_id, date) VALUES
        ('day-a', 1, '2026-01-01'), ('day-b', 1, '2026-01-01');
      INSERT INTO meals(sync_id, daily_log_id, name, calories, protein, carbs, fats) VALUES
        ('kept', 1, 'Test', 0, 0, 0, 0), ('moved', 2, 'Test', 0, 0, 0, 0);
      DELETE FROM sync_outbox;
    `);
    const migrated = await open();
    const outbox = await migrated.getSyncOutboxEntries();
    expect(outbox.filter(entry => entry.collection_name === 'meals')).toEqual([
      expect.objectContaining({ sync_id: 'moved', operation: 'upsert' }),
    ]);
    expect(outbox).toContainEqual(expect.objectContaining({ sync_id: 'day-b', operation: 'delete' }));
    expect(await migrated.getMeals(1)).toHaveLength(2);
    db.exec('DELETE FROM sync_outbox');
    const restarted = await open();
    expect(await restarted.getSyncOutboxEntries()).toEqual([]);
    const selected = await restarted.getAllDataForSync(new Map([['meals', new Set(['moved'])]]));
    expect(selected.dailyLogs).toEqual([]);
    expect(selected.meals).toEqual([
      expect.objectContaining({ sync_id: 'moved', daily_log_sync_id: 'day-a' }),
    ]);
  });

  it('releases the database queue between batches of incoming records', async () => {
    const service = await open();
    mockDatabase.withExclusiveTransactionAsync.mockClear();
    const weights = Array.from({ length: 401 }, (_, index) => ({
      sync_id: String(index), weight: 100, date: '2026-01-01',
    }));
    const pull = service.bulkInsertOrUpdate('weights', weights, []);
    const firstRead = await service.getWeights();
    expect(firstRead.length).toBeGreaterThan(0);
    expect(firstRead.length).toBeLessThan(weights.length);
    expect((await pull).appliedSyncIds).toHaveLength(weights.length);
    expect(mockDatabase.withExclusiveTransactionAsync).toHaveBeenCalledTimes(3);
    expect(await service.getSyncOutboxEntries()).toEqual([]);
    expect(await service.getWeights(2)).toHaveLength(2);
  });

  it('keeps the latest deletion marker across batches', async () => {
    const service = await open();
    const markers = Array.from({ length: 401 }, (_, index) => ({
      collection_name: 'weights' as const, sync_id: String(index), deleted_at: '2026-02-01',
    }));
    await service.upsertSyncTombstones([...markers, { ...markers[0], deleted_at: '2026-01-01' }]);
    const saved = await service.getSyncTombstones();
    expect(saved).toHaveLength(401);
    expect(saved).toContainEqual(markers[0]);
  });
});
