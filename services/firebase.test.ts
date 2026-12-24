import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';

const mockAuth = { currentUser: { uid: 'test' } };
const mockCursor = new Map<string, string>();
const mockRead = jest.fn(async (_name: string) => ({ docs: [] as unknown[] }));
const mockSnapshot = jest.fn(async () => ({ weights: [] }));
const mockApply = jest.fn(async () => ({ appliedSyncIds: ['w'] }));
const mockFrame = jest.fn((callback: FrameRequestCallback) => setTimeout(() => callback(0), 16));
const mockIdle = jest.fn((callback: () => void) => setTimeout(callback, 10));
let mockStateChange: (state: string) => void;

jest.mock('@react-native-async-storage/async-storage', () => ({}));
jest.mock('react-native', () => ({
  Platform: { OS: 'web' },
  AppState: {
    currentState: 'active',
    addEventListener: (_event: string, callback: typeof mockStateChange) => {
      mockStateChange = callback;
      return { remove: jest.fn() };
    },
  },
}));
jest.mock('firebase/app', () => ({ getApps: () => [{}], FirebaseError: Error }));
jest.mock('firebase/auth', () => ({ getAuth: () => mockAuth }));
jest.mock('firebase/firestore', () => ({
  collection: (_db: unknown, _users: string, _id: string, name: string) => name,
  getFirestore: () => ({}),
  getDocs: mockRead,
  query: (name: string, where: string) => name + where,
  where: (_field: string, op: string, value: number) => op + value,
  orderBy: jest.fn(),
  Timestamp: class {
    static fromMillis(value: number) { return value; }
    toMillis() { return 123; }
  },
}));
jest.mock('@/services/database', () => ({
  initDatabase: jest.fn(),
  getSyncTombstones: () => [],
  getSyncOutboxEntries: () => [],
  upsertSyncTombstones: jest.fn(),
  deleteRecordsBySyncIds: jest.fn(),
  clearSyncOutboxEntries: jest.fn(),
  getAllDataForSync: mockSnapshot,
  bulkInsertOrUpdate: mockApply,
  getLastSyncTimestamp: (key: string) => mockCursor.get(key),
  setLastSyncTimestamp: (key: string, value: string) => mockCursor.set(key, value),
}));

const loadSync = () => jest.requireActual<typeof import('./firebase')>('./firebase');

describe('startup sync', () => {
  beforeEach(() => {
    jest.resetModules();
    jest.clearAllMocks();
    mockRead.mockResolvedValue({ docs: [] });
    jest.useFakeTimers();
    mockCursor.clear();
    Object.assign(globalThis, {
      requestAnimationFrame: mockFrame,
      cancelAnimationFrame: clearTimeout,
      requestIdleCallback: mockIdle,
      cancelIdleCallback: clearTimeout,
    });
  });

  afterEach(() => {
    loadSync().stopFirestoreAutoSync();
    jest.useRealTimers();
    for (const key of ['requestAnimationFrame', 'cancelAnimationFrame', 'requestIdleCallback', 'cancelIdleCallback']) {
      Reflect.deleteProperty(globalThis, key);
    }
  });

  it('waits for a frame and idle time and resumes from the saved cursor', async () => {
    const sync = loadSync();
    mockCursor.set('remote_cursor:test:weights', '123');
    sync.startFirestoreAutoSync();
    expect(mockIdle).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(16);
    expect(mockIdle).toHaveBeenCalledTimes(1);
    expect(mockRead).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(10);
    expect(mockRead).toHaveBeenCalledWith('weights>123');
    expect(mockSnapshot).not.toHaveBeenCalled();
    expect((await sync.bidirectionalSync({ force: true })).status).toBe('success');
    expect(mockRead).toHaveBeenCalledWith('weights');
  });

  it('cancels deferred work while inactive and on cleanup', async () => {
    const sync = loadSync();
    sync.startFirestoreAutoSync();
    await jest.advanceTimersByTimeAsync(16);
    mockStateChange('background');
    await jest.advanceTimersByTimeAsync(310000);
    expect(mockRead).not.toHaveBeenCalled();
    mockStateChange('active');
    await jest.advanceTimersByTimeAsync(26);
    expect(mockRead).toHaveBeenCalledWith('weights');
    mockRead.mockClear();
    mockStateChange('background');
    mockStateChange('active');
    sync.stopFirestoreAutoSync();
    await jest.advanceTimersByTimeAsync(310000);
    expect(mockRead).not.toHaveBeenCalled();
  });

  it('fetches missing history once and saves a cursor only after applying the changes', async () => {
    const sync = loadSync();
    const { Timestamp } = jest.requireMock<typeof import('firebase/firestore')>('firebase/firestore');
    mockRead.mockImplementation(async name => ({
      docs: name === 'weights' ? [{
        id: 'w',
        data: () => ({ weight: 90, date: '2026-01-01', server_modified_at: new Timestamp(0, 0) }),
      }] : [],
    }));
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    mockApply.mockRejectedValueOnce(new Error('Write failed'));
    expect((await sync.bidirectionalSync()).status).toBe('failed');
    expect(mockCursor.size).toBe(0);
    error.mockRestore();
    expect((await sync.bidirectionalSync()).status).toBe('success');
    expect(mockSnapshot).toHaveBeenCalledWith(new Map([['weights', new Set(['w'])]]));
    expect(mockCursor.get('remote_cursor:test:weights')).toBe('123');
  });
});
