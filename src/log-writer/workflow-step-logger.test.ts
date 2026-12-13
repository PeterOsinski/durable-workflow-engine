import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ILogger, MemoryLogger } from '../contracts';
import { WorkflowStepLogger } from './workflow-step-logger';
import { WorkflowLogWriter, WorkflowLogEntry } from '../log-writer';

function createMockWriter(): { writer: WorkflowLogWriter; entries: WorkflowLogEntry[] } {
    const entries: WorkflowLogEntry[] = [];
    return {
        entries,
        writer: {
            write: vi.fn((entry: WorkflowLogEntry) => { entries.push(entry); }),
            flush: vi.fn().mockResolvedValue(undefined),
            close: vi.fn(),
        },
    };
}

describe('WorkflowStepLogger', () => {
    let consoleLogger: ILogger;
    let mockWriter: ReturnType<typeof createMockWriter>;
    let stepLogger: WorkflowStepLogger;
    const metadata = {
        workflowId: 'wf-1',
        stepId: 'step-1',
        workflowName: 'test-workflow',
        stepName: 'test-step',
    };

    beforeEach(() => {
        consoleLogger = new MemoryLogger(undefined, 'test');
        mockWriter = createMockWriter();
        stepLogger = new WorkflowStepLogger(consoleLogger, mockWriter.writer, metadata);
    });

    describe('log delegation', () => {
        it('should delegate info() to consoleLogger and writer', () => {
            stepLogger.info('hello', { key: 'value' });

            expect(mockWriter.writer.write).toHaveBeenCalledWith(expect.objectContaining({
                workflowId: 'wf-1',
                stepId: 'step-1',
                workflowName: 'test-workflow',
                stepName: 'test-step',
                level: 'info',
                message: 'hello',
                data: { key: 'value' },
            }));
        });

        it('should delegate error() to consoleLogger and writer', () => {
            stepLogger.error('an error', { code: 500 });

            expect(mockWriter.writer.write).toHaveBeenCalledWith(expect.objectContaining({
                level: 'error',
                message: 'an error',
                data: { code: 500 },
            }));
        });

        it('should delegate warn() to consoleLogger and writer', () => {
            stepLogger.warn('warning');

            expect(mockWriter.writer.write).toHaveBeenCalledWith(expect.objectContaining({
                level: 'warn',
                message: 'warning',
            }));
        });

        it('should delegate debug() to consoleLogger and writer', () => {
            stepLogger.debug('debug info');

            expect(mockWriter.writer.write).toHaveBeenCalledWith(expect.objectContaining({
                level: 'debug',
                message: 'debug info',
            }));
        });

        it('should delegate log() to consoleLogger and writer', () => {
            stepLogger.log('info', 'generic log', { extra: true });

            expect(mockWriter.writer.write).toHaveBeenCalledWith(expect.objectContaining({
                level: 'info',
                message: 'generic log',
                data: { extra: true },
            }));
        });

        it('should persist before throwing on fatal()', () => {
            expect(() => stepLogger.fatal('fatal error', { detail: 'x' })).toThrow('fatal error');

            expect(mockWriter.writer.write).toHaveBeenCalledWith(expect.objectContaining({
                level: 'error',
                message: 'fatal error',
                data: { detail: 'x' },
            }));
        });

        it('should include timestamp in written entry', () => {
            stepLogger.info('timed message');
            const entry = mockWriter.entries[0];
            expect(entry.timestamp).toBeInstanceOf(Date);
        });
    });

    describe('clone', () => {
        it('should return a new WorkflowStepLogger that also writes to DB', () => {
            const cloned = stepLogger.clone('sub-module');
            cloned.info('from clone');

            expect(mockWriter.writer.write).toHaveBeenCalledWith(expect.objectContaining({
                message: 'from clone',
                workflowId: 'wf-1',
            }));
        });

        it('cloned logger should be a WorkflowStepLogger (not raw ILogger)', () => {
            const cloned = stepLogger.clone('sub-module');
            expect(cloned).toBeInstanceOf(WorkflowStepLogger);
        });
    });

    describe('context delegation', () => {
        it('should delegate setContext to consoleLogger', () => {
            const spy = vi.spyOn(consoleLogger, 'setContext');
            stepLogger.setContext({ ctxKey: 'ctxVal' });
            expect(spy).toHaveBeenCalledWith({ ctxKey: 'ctxVal' });
        });

        it('should delegate addToContext to consoleLogger', () => {
            const spy = vi.spyOn(consoleLogger, 'addToContext');
            stepLogger.addToContext({ more: 'data' });
            expect(spy).toHaveBeenCalledWith({ more: 'data' });
        });

        it('should delegate setCtxId to consoleLogger', () => {
            const spy = vi.spyOn(consoleLogger, 'setCtxId');
            stepLogger.setCtxId('ctx-123');
            expect(spy).toHaveBeenCalledWith('ctx-123');
        });

        it('should delegate setNoop to consoleLogger', () => {
            const spy = vi.spyOn(consoleLogger, 'setNoop');
            stepLogger.setNoop();
            expect(spy).toHaveBeenCalled();
        });
    });
});
