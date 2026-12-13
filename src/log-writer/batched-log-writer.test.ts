import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { BatchedLogWriter, type PersistFunction } from './batched-log-writer';
import { WorkflowLogEntry } from '../log-writer';
import { CleanupFunction } from '../log-writer';

function makeEntry(overrides: Partial<WorkflowLogEntry> = {}): WorkflowLogEntry {
    return {
        workflowId: 'wf-1',
        stepId: 'step-1',
        workflowName: 'test-workflow',
        stepName: 'test-step',
        timestamp: new Date(),
        level: 'info',
        message: 'test message',
        ...overrides,
    };
}

describe('BatchedLogWriter', () => {
    let persistFn: ReturnType<typeof vi.fn<PersistFunction>>;
    let writer: BatchedLogWriter;

    beforeEach(() => {
        vi.useFakeTimers();
        persistFn = vi.fn<PersistFunction>().mockResolvedValue(undefined);
    });

    afterEach(() => {
        writer?.close();
        vi.useRealTimers();
    });

    describe('write', () => {
        it('should add entries to the buffer', () => {
            writer = new BatchedLogWriter(persistFn, { maxBatchSize: 5, maxBufferLatencyMs: 1000 });
            writer.write(makeEntry());
            expect(persistFn).not.toHaveBeenCalled();
        });

        it('should trigger flush when batch size is reached', async () => {
            writer = new BatchedLogWriter(persistFn, { maxBatchSize: 3, maxBufferLatencyMs: 1000 });
            writer.write(makeEntry());
            writer.write(makeEntry());
            writer.write(makeEntry());

            await vi.advanceTimersByTimeAsync(10);

            expect(persistFn).toHaveBeenCalledTimes(1);
        });

        it('should not flush if batch size not reached', () => {
            writer = new BatchedLogWriter(persistFn, { maxBatchSize: 10, maxBufferLatencyMs: 5000 });
            writer.write(makeEntry());
            writer.write(makeEntry());
            expect(persistFn).not.toHaveBeenCalled();
        });

        it('should not write after close', async () => {
            writer = new BatchedLogWriter(persistFn, { maxBatchSize: 1 });
            writer.close();
            writer.write(makeEntry());

            await vi.advanceTimersByTimeAsync(10);

            expect(persistFn).not.toHaveBeenCalled();
        });
    });

    describe('flush', () => {
        it('should flush buffered entries after latency buffer', async () => {
            writer = new BatchedLogWriter(persistFn, { maxBatchSize: 10, maxBufferLatencyMs: 1000 });
            writer.write(makeEntry({ message: 'msg-1' }));
            writer.write(makeEntry({ message: 'msg-2' }));

            await vi.advanceTimersByTimeAsync(1100);

            expect(persistFn).toHaveBeenCalledTimes(1);
            const batch = persistFn.mock.calls[0][0] as WorkflowLogEntry[];
            expect(batch).toHaveLength(2);
            expect(batch[0].message).toBe('msg-1');
            expect(batch[1].message).toBe('msg-2');
        });

        it('should clear buffer after flush', async () => {
            writer = new BatchedLogWriter(persistFn, { maxBatchSize: 10, maxBufferLatencyMs: 1000 });
            writer.write(makeEntry());

            await vi.advanceTimersByTimeAsync(1100);
            expect(persistFn).toHaveBeenCalledTimes(1);

            persistFn.mockClear();

            await vi.advanceTimersByTimeAsync(1050);
            expect(persistFn).not.toHaveBeenCalled();
        });

        it('should guard against concurrent flushes', async () => {
            let pendingResolve: (() => void) | null = null;
            const persistDeferred = (entries: WorkflowLogEntry[]) => new Promise<void>(resolve => {
                pendingResolve = resolve;
            });
            const deferredFn = vi.fn(persistDeferred);

            writer = new BatchedLogWriter(deferredFn, { maxBatchSize: 2, maxBufferLatencyMs: 1000 });
            writer.write(makeEntry());
            writer.write(makeEntry());

            await vi.advanceTimersByTimeAsync(10);

            expect(deferredFn).toHaveBeenCalledTimes(1);

            writer.write(makeEntry());
            writer.write(makeEntry());

            await vi.advanceTimersByTimeAsync(10);

            expect(deferredFn).toHaveBeenCalledTimes(1);

            pendingResolve!();
        });

        it('should handle persist errors gracefully', async () => {
            const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
            const errorFn = vi.fn().mockRejectedValue(new Error('DB error'));

            writer = new BatchedLogWriter(errorFn, { maxBatchSize: 2, maxBufferLatencyMs: 1000 });
            writer.write(makeEntry());
            writer.write(makeEntry());

            await vi.advanceTimersByTimeAsync(10);

            expect(consoleError).toHaveBeenCalledWith('[BatchedLogWriter] flush failed:', expect.any(Error));
            consoleError.mockRestore();
        });
    });

    describe('close', () => {
        it('should flush remaining entries on close', async () => {
            writer = new BatchedLogWriter(persistFn, { maxBatchSize: 10, maxBufferLatencyMs: 1000 });
            writer.write(makeEntry({ message: 'closing' }));
            writer.close();

            await vi.advanceTimersByTimeAsync(10);

            expect(persistFn).toHaveBeenCalledTimes(1);
            const batch = persistFn.mock.calls[0][0] as WorkflowLogEntry[];
            expect(batch[0].message).toBe('closing');
        });

        it('should be idempotent', async () => {
            writer = new BatchedLogWriter(persistFn, { maxBatchSize: 10 });
            writer.write(makeEntry());
            writer.close();
            writer.close();
            writer.close();

            await vi.advanceTimersByTimeAsync(10);

            expect(persistFn).toHaveBeenCalledTimes(1);
        });

        it('should stop the flush timer', () => {
            writer = new BatchedLogWriter(persistFn, { maxBatchSize: 10, maxBufferLatencyMs: 1000 });
            writer.write(makeEntry());
            writer.close();

            vi.advanceTimersByTime(5000);
            expect(persistFn).toHaveBeenCalledTimes(1);
        });
    });

    describe('cleanup', () => {
        let cleanupFn: ReturnType<typeof vi.fn>;

        beforeEach(() => {
            cleanupFn = vi.fn().mockResolvedValue(0);
        });

        it('should not start cleanup when no cleanup function provided', () => {
            writer = new BatchedLogWriter(persistFn, { maxBatchSize: 10 });
            writer.startCleanup();
            expect(cleanupFn).not.toHaveBeenCalled();
        });

        it('should run cleanup immediately on start', async () => {
            cleanupFn.mockResolvedValue(5);
            writer = new BatchedLogWriter(persistFn, {
                maxBatchSize: 10,
                cleanup: { maxAgeDays: 14, intervalMs: 3_600_000, batchSize: 500 }
            }, cleanupFn as unknown as CleanupFunction);

            writer.startCleanup();

            await vi.advanceTimersByTimeAsync(0);

            expect(cleanupFn).toHaveBeenCalledTimes(1);
            const cutoff = cleanupFn.mock.calls[0][0] as Date;
            const batchSize = cleanupFn.mock.calls[0][1] as number;
            expect(batchSize).toBe(500);
            const expectedCutoff = Date.now() - 14 * 86_400_000;
            expect(cutoff.getTime()).toBeCloseTo(expectedCutoff, -3);
        });

        it('should run cleanup on interval', async () => {
            writer = new BatchedLogWriter(persistFn, {
                maxBatchSize: 10,
                cleanup: { maxAgeDays: 7, intervalMs: 1000 }
            }, cleanupFn as unknown as CleanupFunction);

            writer.startCleanup();

            await vi.advanceTimersByTimeAsync(0);
            expect(cleanupFn).toHaveBeenCalledTimes(1);

            await vi.advanceTimersByTimeAsync(1100);
            expect(cleanupFn).toHaveBeenCalledTimes(2);

            const cutoff = cleanupFn.mock.calls[1][0] as Date;
            const expectedCutoff = Date.now() - 7 * 86_400_000;
            expect(cutoff.getTime()).toBeCloseTo(expectedCutoff, -3);
        });

        it('should not run cleanup when already cleaning', async () => {
            let resolveCleanup!: () => void;
            cleanupFn.mockImplementation(() => new Promise<number>(resolve => { resolveCleanup = () => resolve(0); }));

            writer = new BatchedLogWriter(persistFn, {
                maxBatchSize: 10,
                cleanup: { intervalMs: 1000 }
            }, cleanupFn as unknown as CleanupFunction);

            writer.startCleanup();

            await vi.advanceTimersByTimeAsync(0);
            expect(cleanupFn).toHaveBeenCalledTimes(1);

            await vi.advanceTimersByTimeAsync(1100);
            expect(cleanupFn).toHaveBeenCalledTimes(1);

            resolveCleanup();
        });

        it('should not run cleanup after close', async () => {
            writer = new BatchedLogWriter(persistFn, {
                maxBatchSize: 10,
                cleanup: { intervalMs: 1000 }
            }, cleanupFn as unknown as CleanupFunction);

            writer.startCleanup();
            await vi.advanceTimersByTimeAsync(0);
            cleanupFn.mockClear();
            writer.close();

            await vi.advanceTimersByTimeAsync(1100);
            expect(cleanupFn).not.toHaveBeenCalled();
        });

        it('should handle cleanup errors gracefully', async () => {
            const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
            cleanupFn.mockRejectedValue(new Error('cleanup DB error'));

            writer = new BatchedLogWriter(persistFn, {
                maxBatchSize: 10,
                cleanup: { intervalMs: 1000 }
            }, cleanupFn as unknown as CleanupFunction);

            writer.startCleanup();
            await vi.advanceTimersByTimeAsync(0);

            expect(consoleError).toHaveBeenCalledWith('[BatchedLogWriter] cleanup failed:', expect.any(Error));
            consoleError.mockRestore();
        });

        it('should log when records are deleted', async () => {
            const consoleLog = vi.spyOn(console, 'log').mockImplementation(() => {});
            cleanupFn.mockResolvedValue(42);

            writer = new BatchedLogWriter(persistFn, {
                maxBatchSize: 10,
                cleanup: { maxAgeDays: 30, intervalMs: 1000 }
            }, cleanupFn as unknown as CleanupFunction);

            writer.startCleanup();
            await vi.advanceTimersByTimeAsync(0);

            expect(consoleLog).toHaveBeenCalledWith('[BatchedLogWriter] cleanup: removed 42 logs older than 30 days');
            consoleLog.mockRestore();
        });

        it('should be a no-op when already started', async () => {
            writer = new BatchedLogWriter(persistFn, {
                maxBatchSize: 10,
                cleanup: { intervalMs: 1000 }
            }, cleanupFn as unknown as CleanupFunction);

            writer.startCleanup();
            await vi.advanceTimersByTimeAsync(0);
            expect(cleanupFn).toHaveBeenCalledTimes(1);

            cleanupFn.mockClear();
            writer.startCleanup();
            writer.startCleanup();
            await vi.advanceTimersByTimeAsync(0);

            expect(cleanupFn).not.toHaveBeenCalled();
        });
    });
});
