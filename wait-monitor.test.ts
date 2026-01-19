import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { WaitMonitor } from './wait-monitor';
import { MockWorkflowStorage } from './storage/mock/mock';
import { WorkflowWorker } from './worker';
import { Logger } from '../utils/logger';
import { waitRegistry, WaitType, CompletedWait } from './wait-registry';

describe('WaitMonitor', () => {
    let storage: MockWorkflowStorage;
    let worker: WorkflowWorker;
    let logger: Logger;
    let monitor: WaitMonitor;

    beforeEach(() => {
        storage = new MockWorkflowStorage();
        worker = {
            resumeWorkflow: vi.fn()
        } as any;
        logger = {
            info: vi.fn(),
            error: vi.fn(),
            debug: vi.fn(),
        } as any;

        monitor = new WaitMonitor(worker, logger, storage);

        // Clear registry between tests
        (waitRegistry as any).handlers.clear();
    });

    afterEach(() => {
        vi.clearAllTimers();
    });

    describe('constructor', () => {
        it('should create WaitMonitor instance with dependencies', () => {
            expect(monitor).toBeDefined();
            expect(monitor).toBeInstanceOf(WaitMonitor);
        });
    });

    describe('start', () => {
        it('should register handlers from the global registry', async () => {
            // Create mock handlers
            const mockHandler1 = {
                type: 'time-delay' as WaitType,
                checkCompletion: vi.fn(),
                setupWait: vi.fn(),
                cancelWait: vi.fn(),
                checkPendingWaits: vi.fn().mockResolvedValue([]),
                getCheckInterval: vi.fn().mockReturnValue(1000)
            };

            const mockHandler2 = {
                type: 'workflow-group' as WaitType,
                checkCompletion: vi.fn(),
                setupWait: vi.fn(),
                cancelWait: vi.fn(),
                checkPendingWaits: vi.fn().mockResolvedValue([]),
                getCheckInterval: vi.fn().mockReturnValue(2000)
            };

            // Register handlers in global registry
            waitRegistry.register(mockHandler1);
            waitRegistry.register(mockHandler2);

            await monitor.start();

            // Verify logger was called
            expect(logger.info).toHaveBeenCalledWith('Wait monitor started');
        });

        it('should set up timeout timer even for handlers without monitoring capabilities', async () => {
            // Create handler without checkPendingWaits/getCheckInterval
            const mockHandler = {
                type: 'external-api' as WaitType,
                checkCompletion: vi.fn(),
                setupWait: vi.fn(),
                cancelWait: vi.fn()
            };

            waitRegistry.register(mockHandler);

            // Spy on setInterval to ensure it's called once for timeout checking
            const setIntervalSpy = vi.spyOn(global, 'setInterval');

            await monitor.start();

            // setInterval should be called once for the timeout timer (every 30 seconds)
            expect(setIntervalSpy).toHaveBeenCalledTimes(1);
            expect(setIntervalSpy).toHaveBeenCalledWith(expect.any(Function), 30000);

            setIntervalSpy.mockRestore();
        });
    });

    describe('registerHandler', () => {
        it('should set up interval timer for handler with monitoring capabilities', () => {
            const mockHandler = {
                type: 'time-delay' as WaitType,
                checkCompletion: vi.fn(),
                setupWait: vi.fn(),
                cancelWait: vi.fn(),
                checkPendingWaits: vi.fn().mockResolvedValue([]),
                getCheckInterval: vi.fn().mockReturnValue(1000)
            };

            // Use fake timers
            vi.useFakeTimers();

            (monitor as any).registerHandler(mockHandler);

            // Verify timer was set up
            expect((monitor as any).handlerTimers.has('time-delay')).toBe(true);

            vi.useRealTimers();
        });

        it('should not set up timer for handler without monitoring capabilities', () => {
            const mockHandler = {
                type: 'user-input' as WaitType,
                checkCompletion: vi.fn(),
                setupWait: vi.fn(),
                cancelWait: vi.fn()
            };

            (monitor as any).registerHandler(mockHandler);

            // Verify no timer was set up
            expect((monitor as any).handlerTimers.has('user-input')).toBe(false);
        });

        it('should call checkPendingWaits periodically and resume completed workflows', async () => {
            const completedWaits: CompletedWait[] = [
                {
                    workflowId: 'wf-1',
                    waitType: 'time-delay',
                    waitId: 'wait-1',
                    result: {
                        type: 'time-delay',
                        delayId: 'wait-1',
                        completedAt: new Date()
                    }
                }
            ];

            const mockHandler = {
                type: 'time-delay' as WaitType,
                checkCompletion: vi.fn(),
                setupWait: vi.fn(),
                cancelWait: vi.fn(),
                checkPendingWaits: vi.fn().mockResolvedValue(completedWaits),
                getCheckInterval: vi.fn().mockReturnValue(1000)
            };

            vi.useFakeTimers();

            (monitor as any).registerHandler(mockHandler);

            // Advance time to trigger the interval
            await vi.advanceTimersByTimeAsync(1000);

            // Verify checkPendingWaits was called
            expect(mockHandler.checkPendingWaits).toHaveBeenCalled();

            // Verify resumeWorkflow was called with wrapped result
            expect(worker.resumeWorkflow).toHaveBeenCalledWith(
                'wf-1',
                'time-delay',
                'wait-1',
                {
                    timeout: false,
                    result: completedWaits[0].result
                }
            );

            vi.useRealTimers();
        });

        it('should handle errors in checkPendingWaits gracefully', async () => {
            const mockHandler = {
                type: 'time-delay' as WaitType,
                checkCompletion: vi.fn(),
                setupWait: vi.fn(),
                cancelWait: vi.fn(),
                checkPendingWaits: vi.fn().mockRejectedValue(new Error('Check failed')),
                getCheckInterval: vi.fn().mockReturnValue(1000)
            };

            vi.useFakeTimers();

            (monitor as any).registerHandler(mockHandler);

            // Advance time to trigger the interval
            await vi.advanceTimersByTimeAsync(1000);

            // Verify error was logged
            expect(logger.error).toHaveBeenCalledWith(
                'Error checking pending waits for time-delay',
                { error: expect.any(Error) }
            );

            vi.useRealTimers();
        });

        it('should not execute when monitor is stopped', async () => {
            const mockHandler = {
                type: 'time-delay' as WaitType,
                checkCompletion: vi.fn(),
                setupWait: vi.fn(),
                cancelWait: vi.fn(),
                checkPendingWaits: vi.fn().mockResolvedValue([]),
                getCheckInterval: vi.fn().mockReturnValue(1000)
            };

            vi.useFakeTimers();

            (monitor as any).registerHandler(mockHandler);

            // Stop the monitor
            await monitor.stop();

            // Advance time - should not trigger execution
            await vi.advanceTimersByTimeAsync(1000);

            // Verify checkPendingWaits was not called after stop
            expect(mockHandler.checkPendingWaits).not.toHaveBeenCalled();

            vi.useRealTimers();
        });
    });

    describe('resumeWorkflow', () => {
        it('should delegate to worker.resumeWorkflow', async () => {
            const workflowId = 'test-workflow';
            const waitType = 'time-delay' as WaitType;
            const waitId = 'test-wait';
            const result = {
                type: 'time-delay' as const,
                delayId: 'test-wait',
                completedAt: new Date()
            };

            await monitor.resumeWorkflow(workflowId, waitType, waitId, { result, timeout: false });

            expect(worker.resumeWorkflow).toHaveBeenCalledWith(
                workflowId,
                waitType,
                waitId,
                { result, timeout: false }
            );
        });
    });

    describe('stop', () => {
        it('should set running to false and clear all timers', async () => {
            // Set up some timers
            const mockHandler1 = {
                type: 'time-delay' as WaitType,
                checkCompletion: vi.fn(),
                setupWait: vi.fn(),
                cancelWait: vi.fn(),
                checkPendingWaits: vi.fn().mockResolvedValue([]),
                getCheckInterval: vi.fn().mockReturnValue(1000)
            };

            const mockHandler2 = {
                type: 'workflow-group' as WaitType,
                checkCompletion: vi.fn(),
                setupWait: vi.fn(),
                cancelWait: vi.fn(),
                checkPendingWaits: vi.fn().mockResolvedValue([]),
                getCheckInterval: vi.fn().mockReturnValue(2000)
            };

            vi.useFakeTimers();

            (monitor as any).registerHandler(mockHandler1);
            (monitor as any).registerHandler(mockHandler2);

            // Verify timers exist
            expect((monitor as any).handlerTimers.size).toBe(2);

            // Spy on clearInterval
            const clearIntervalSpy = vi.spyOn(global, 'clearInterval');

            await monitor.start(); // This will also set up the timeout timer
            await monitor.stop();

            // Verify running flag is set to false
            expect((monitor as any).running).toBe(false);

            // Verify all timers were cleared (2 handler timers + 1 timeout timer)
            expect(clearIntervalSpy).toHaveBeenCalledTimes(3);

            // Verify logger was called
            expect(logger.info).toHaveBeenCalledWith('Wait monitor stopped');

            vi.useRealTimers();
            clearIntervalSpy.mockRestore();
        });

        it('should handle stop when no timers exist', async () => {
            const clearIntervalSpy = vi.spyOn(global, 'clearInterval');

            await monitor.stop();

            expect((monitor as any).running).toBe(false);
            expect(logger.info).toHaveBeenCalledWith('Wait monitor stopped');
            expect(clearIntervalSpy).not.toHaveBeenCalled();

            clearIntervalSpy.mockRestore();
        });
    });

    describe('integration with multiple handlers', () => {
        it('should handle multiple handlers with different intervals', async () => {
            const handler1CompletedWaits: CompletedWait[] = [
                {
                    workflowId: 'wf-1',
                    waitType: 'time-delay',
                    waitId: 'wait-1',
                    result: {
                        type: 'time-delay',
                        delayId: 'wait-1',
                        completedAt: new Date()
                    }
                }
            ];

            const handler2CompletedWaits: CompletedWait[] = [
                {
                    workflowId: 'wf-2',
                    waitType: 'workflow-group',
                    waitId: 'wait-2',
                    result: {
                        type: 'workflow-group',
                        groupId: 'group-1',
                        totalTasks: 1,
                        completedTasks: 1,
                        failedTasks: 0,
                        status: 'completed',
                        timeout: false,
                        memberWorkflows: []
                    }
                }
            ];

            const mockHandler1 = {
                type: 'time-delay' as WaitType,
                checkCompletion: vi.fn(),
                setupWait: vi.fn(),
                cancelWait: vi.fn(),
                checkPendingWaits: vi.fn().mockResolvedValue(handler1CompletedWaits),
                getCheckInterval: vi.fn().mockReturnValue(1000)
            };

            const mockHandler2 = {
                type: 'workflow-group' as WaitType,
                checkCompletion: vi.fn(),
                setupWait: vi.fn(),
                cancelWait: vi.fn(),
                checkPendingWaits: vi.fn().mockResolvedValue(handler2CompletedWaits),
                getCheckInterval: vi.fn().mockReturnValue(2000)
            };

            vi.useFakeTimers();

            (monitor as any).registerHandler(mockHandler1);
            (monitor as any).registerHandler(mockHandler2);

            // Advance time to trigger first handler (1000ms)
            await vi.advanceTimersByTimeAsync(1000);

            expect(mockHandler1.checkPendingWaits).toHaveBeenCalled();
            expect(worker.resumeWorkflow).toHaveBeenCalledWith(
                'wf-1',
                'time-delay',
                'wait-1',
                {
                    timeout: false,
                    result: handler1CompletedWaits[0].result
                }
            );

            // Advance additional time to trigger second handler (1000ms more = 2000ms total)
            await vi.advanceTimersByTimeAsync(1000);

            expect(mockHandler2.checkPendingWaits).toHaveBeenCalled();
            expect(worker.resumeWorkflow).toHaveBeenCalledWith(
                'wf-2',
                'workflow-group',
                'wait-2',
                {
                    timeout: false,
                    result: handler2CompletedWaits[0].result
                }
            );

            vi.useRealTimers();
        });
    });
});
