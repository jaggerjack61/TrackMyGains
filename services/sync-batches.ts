const SYNC_BATCH_SIZE = 200;

export const forEachSyncBatch = async <T>(
  records: readonly T[],
  processBatch: (batch: readonly T[]) => void | Promise<void>,
) => {
  for (let start = 0; start < records.length; start += SYNC_BATCH_SIZE) {
    if (start > 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
    await processBatch(records.slice(start, start + SYNC_BATCH_SIZE));
  }
};
