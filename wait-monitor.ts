import { WorkflowStorage } from './storage/storage';
import { WorkflowWorker } from './worker';
import { Logger } from '../utils/logger';
import { waitRegistry, WaitMonitor as WaitMonitorInterface, WaitResultWrapper, WaitType, WaitHandler } from './wait-registry';

/**
 * Background monitoring service for asynchronous workflow waiting.
 *
 * The WaitMonitor enables workflows to pause execution and wait for external events
 * or conditions (time delays, external API responses, user input, workflow groups),
 * then automatically resume when those conditions are met.
 *
 * It periodically checks registered wait handlers for completed waits and resumes
 * the corresponding workflows with their results. Additionally, it monitors for
 * expired timeouts and resumes workflows with timeout results.
 *
 * This allows the workflow engine to handle complex, event-driven business processes
 * that require waiting for external dependencies while maintaining efficient resource usage.
 */
export class WaitMonitor implements WaitMonitorInterface {
    private running = true;
    private handlerTimers = new Map<string, NodeJS.Timeout>();
    private timeoutTimer: NodeJS.Timeout | null = null;
    private started: boolean = false

    constructor(
        private worker: WorkflowWorker,
        private logger: Logger,
        private storage: WorkflowStorage, // We'll need access to storage to check for expired timeouts
        private timeoutCheckIntervalMs: number = 30000 // Check for timeouts every 30 seconds (configurable)
    ) { }

    async start(): Promise<void> {
        if (this.started) {
            return
        }
        // Register all handlers from the global registry
        for (const type of waitRegistry.getAllTypes()) {
            const handler = waitRegistry.get(type);
            if (handler) {
                this.registerHandler(handler);
            }
        }

        // Start timeout checking
        this.startTimeoutChecking();

        this.logger.info('Wait monitor started');
        this.started = true
    }

    private registerHandler(handler: WaitHandler<any>) {
        if (!handler.checkPendingWaits && !handler.getCheckInterval) {
            return
        }

        const timer = setInterval(async () => {
            if (this.running) {
                try {
                    const completedWaits = await handler.checkPendingWaits!();
                    this.logger.debug('check pending waits', { handler: handler.type, completedWaits: completedWaits.length })
                    for (const wait of completedWaits) {
                        // Wrap normal completion results in WaitResultWrapper
                        const resultWrapper: WaitResultWrapper<any> = {
                            timeout: false,
                            result: wait.result
                        };
                        await this.resumeWorkflow(wait.workflowId, wait.waitType, wait.waitId, resultWrapper);
                    }
                } catch (error) {
                    this.logger.error(`Error checking pending waits for ${handler.type}`, { error });
                }
            }
        }, handler.getCheckInterval!());
        this.handlerTimers.set(handler.type, timer);

    }

    private startTimeoutChecking(): void {
        this.timeoutTimer = setInterval(async () => {
            if (this.running) {
                try {
                    await this.checkExpiredTimeouts();
                } catch (error) {
                    this.logger.error('Error checking expired timeouts', { error });
                }
            }
        }, this.timeoutCheckIntervalMs);
    }

    private async checkExpiredTimeouts(): Promise<void> {
        const now = new Date();
        const expiredWaits = await this.storage.getExpiredWaitStates(now);
        this.logger.debug('checking expired timeouts', { expiredWaits: expiredWaits.length })

        for (const expiredWait of expiredWaits) {
            try {

                // Resume the workflow with the timeout result wrapper using original wait type
                await this.resumeWorkflow(expiredWait.workflowId, expiredWait.type as WaitType, expiredWait.id, {
                    timeout: true,
                    timeoutAt: expiredWait.timeoutAt,
                });

                this.logger.info('workflow resumed due to timeout', {
                    workflowId: expiredWait.workflowId,
                    waitType: expiredWait.type,
                    waitId: expiredWait.id,
                    timeoutAt: expiredWait.timeoutAt
                });
            } catch (error) {
                this.logger.error('error resuming workflow due to timeout', {
                    workflowId: expiredWait.workflowId,
                    waitType: expiredWait.type,
                    waitId: expiredWait.id,
                    error
                });
            }
        }
    }

    async resumeWorkflow(workflowId: string, waitType: WaitType, waitId: string, result: WaitResultWrapper<any>): Promise<void> {
        await this.worker.resumeWorkflow(workflowId, waitType as any, waitId, result);
    }

    async stop(): Promise<void> {
        this.running = false;
        for (const timer of this.handlerTimers.values()) {
            clearInterval(timer);
        }
        if (this.timeoutTimer) {
            clearInterval(this.timeoutTimer);
            this.timeoutTimer = null;
        }
        this.logger.info('Wait monitor stopped');
    }
}
