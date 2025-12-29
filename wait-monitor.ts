import { WorkflowStorage } from './storage/storage';
import { WorkflowWorker } from './worker';
import { Logger } from '../utils/logger';
import { waitRegistry, WaitMonitor as WaitMonitorInterface } from './wait-registry';

/**
 * Background monitoring service for asynchronous workflow waiting.
 *
 * The WaitMonitor enables workflows to pause execution and wait for external events
 * or conditions (time delays, external API responses, user input, workflow groups),
 * then automatically resume when those conditions are met.
 *
 * It periodically checks registered wait handlers for completed waits and resumes
 * the corresponding workflows with their results. This allows the workflow engine
 * to handle complex, event-driven business processes that require waiting for
 * external dependencies while maintaining efficient resource usage.
 */
export class WaitMonitor implements WaitMonitorInterface {
    private running = true;
    private handlerTimers = new Map<string, NodeJS.Timeout>();

    constructor(
        private worker: WorkflowWorker,
        private logger: Logger
    ) { }

    async start(): Promise<void> {
        // Register all handlers from the global registry
        for (const type of waitRegistry.getAllTypes()) {
            const handler = waitRegistry.get(type);
            if (handler) {
                this.registerHandler(handler);
            }
        }

        this.logger.info('Wait monitor started');
    }

    private registerHandler(handler: any) {
        if (handler.checkPendingWaits && handler.getCheckInterval) {
            const timer = setInterval(async () => {
                if (this.running) {
                    try {
                        const completedWaits = await handler.checkPendingWaits();
                        for (const wait of completedWaits) {
                            await this.resumeWorkflow(wait.workflowId, wait.waitType, wait.waitId, wait.result);
                        }
                    } catch (error) {
                        this.logger.error(`Error checking pending waits for ${handler.type}`, { error });
                    }
                }
            }, handler.getCheckInterval());
            this.handlerTimers.set(handler.type, timer);
        }
    }

    async resumeWorkflow(workflowId: string, waitType: string, waitId: string, result: any): Promise<void> {
        await this.worker.resumeWorkflow(workflowId, waitType as any, waitId, result);
    }

    async stop(): Promise<void> {
        this.running = false;
        for (const timer of this.handlerTimers.values()) {
            clearInterval(timer);
        }
        this.logger.info('Wait monitor stopped');
    }
}
