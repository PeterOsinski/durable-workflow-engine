import { WorkflowLogEntry, WorkflowLogWriter } from '../log-writer';
import { CleanupFunction } from '../log-writer';

export type PersistFunction = (entries: WorkflowLogEntry[]) => Promise<void>;

export class BatchedLogWriter implements WorkflowLogWriter {
    private buffer: WorkflowLogEntry[] = [];
    private flushTimer: ReturnType<typeof setInterval> | null = null;
    private cleanupTimer: ReturnType<typeof setInterval> | null = null;
    private flushing = false;
    private cleaning = false;
    private closed = false;
    private seq = 0;

    constructor(
        private persist: PersistFunction,
        private options: {
            maxBatchSize?: number;
            maxBufferLatencyMs?: number;
            cleanup?: {
                maxAgeDays?: number;
                intervalMs?: number;
                batchSize?: number;
            };
        } = {},
        private cleanupFn?: CleanupFunction
    ) {
        const ms = options.maxBufferLatencyMs ?? 5000;
        this.flushTimer = setInterval(() => this.flush(), ms);
    }

    startCleanup(): void {
        if (!this.cleanupFn) return;
        if (this.cleanupTimer) return;
        const interval = this.options.cleanup?.intervalMs ?? 3_600_000;
        this.cleanupTimer = setInterval(() => this.runCleanup(), interval);
        this.runCleanup();
    }

    private async runCleanup(): Promise<void> {
        if (this.cleaning || this.closed || !this.cleanupFn) return;
        this.cleaning = true;
        try {
            const maxAgeDays = this.options.cleanup?.maxAgeDays ?? 14;
            const batchSize = this.options.cleanup?.batchSize ?? 1000;
            const cutoff = new Date(Date.now() - maxAgeDays * 86_400_000);
            const deleted = await this.cleanupFn(cutoff, batchSize);
            if (deleted > 0) {
                console.log(`[BatchedLogWriter] cleanup: removed ${deleted} logs older than ${maxAgeDays} days`);
            }
        } catch (err) {
            console.error('[BatchedLogWriter] cleanup failed:', err);
        } finally {
            this.cleaning = false;
        }
    }

    write(entry: WorkflowLogEntry): void {
        if (this.closed) return;
        entry.seq = ++this.seq;
        this.buffer.push(entry);
        if (this.buffer.length >= (this.options.maxBatchSize ?? 20)) {
            setTimeout(() => this.flush(), 0);
        }
    }

    async flush(): Promise<void> {
        if (this.flushing || this.buffer.length === 0) return;
        this.flushing = true;
        const batch = this.buffer.splice(0);
        try {
            await this.persist(batch);
        } catch (err) {
            console.error('[BatchedLogWriter] flush failed:', err);
        } finally {
            this.flushing = false;
            if (!this.closed && this.buffer.length >= (this.options.maxBatchSize ?? 20)) {
                setTimeout(() => this.flush(), 0);
            }
        }
    }

    close(): void {
        if (this.closed) return;
        this.closed = true;
        if (this.flushTimer) {
            clearInterval(this.flushTimer);
            this.flushTimer = null;
        }
        if (this.cleanupTimer) {
            clearInterval(this.cleanupTimer);
            this.cleanupTimer = null;
        }
        this.flush();
    }
}
