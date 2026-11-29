import { WaitHandler, ExternalApiResult, WaitOptions, WaitHandlerContext, CompletedWait, WaitOptionsForType } from '../wait-registry';
import { WorkflowStorage } from '../storage/storage';
import { HttpClient } from '../../utils/httpClient';
import { Logger } from '@/utils/logger';

export interface ExternalApiWaitResponse {
    statusCode: number;
    headers: Record<string, string>;
    body: any;
}
export type ExternalApiWaitReturn<T> =
    | { type: 'final', data?: T, error?: string, errorData?: Record<string, unknown> }
    | { type: 'wait', retryDelayMs?: number };

export interface ExternalApiWaitOptions<T = any, C = Record<string, unknown>> extends WaitOptions<C> {
    method: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH' | 'HEAD' | 'OPTIONS';
    url: string;
    headers?: Record<string, string>;
    body?: any;
    /**
     * Response handler function that determines how to handle API responses.
     *
     * IMPORTANT CONSTRAINTS for database storage:
     * - Must be a simple, synchronous function
     * - No closures or external variable references
     * - No async/await syntax
     * - Only access the 'response' parameter
     * - Keep logic simple (status code checks, basic response inspection)
     *
     * The function will be serialized using toString() and reconstructed using new Function().
     * Complex handlers should be avoided due to serialization limitations and security concerns.
     *
     * Example:
     * ```typescript
     * responseHandler: (response) => {
     *   if (response.statusCode === 200) {
     *     return { type: 'final', data: response.body };
     *   } else {
     *     return { type: 'final', error: 'API call failed' };
     *   }
     * }
     * ```
     */
    responseHandler: (response: ExternalApiWaitResponse) => ExternalApiWaitReturn<T>
    responseHandlerSource?: string,
    maxRetries?: number;
    initialDelayMs?: number;
}

export class ExternalApiWaitHandler implements WaitHandler<'external-api'> {
    readonly type = 'external-api';

    constructor(
        private storage: WorkflowStorage,
        private httpClient: HttpClient,
        private defaultCheckIntervalMs: number = 30 * 1000, // Default 30 seconds
        private logger = new Logger(undefined, 'external-api-wait-handler')
    ) { }

    getCheckInterval(): number {
        return this.defaultCheckIntervalMs;
    }

    /**
     * Check all pending external API waits across all workflows that are due for checking.
     *
     * Note: While each workflow can have only one active wait state at a time,
     * multiple workflows can be waiting for external API calls simultaneously.
     * This method processes all such waits in batch for efficiency.
     */
    async checkPendingWaits(): Promise<CompletedWait[]> {
        const now = new Date();
        const dueWaits = await this.storage.getPendingWaitStatesByType('external-api', now);

        const completedWaits: CompletedWait[] = [];

        for (const wait of dueWaits) {
            const result = await this.checkCompletion(wait.waitId, { workflowId: wait.workflowId });
            if (result) {
                completedWaits.push({
                    workflowId: wait.workflowId,
                    waitType: this.type,
                    waitId: wait.waitId,
                    result
                });
                // Mark wait state as completed. Persist the wrapper, not the bare
                // `ExternalApiResult`: `WorkflowWorker.waitFor` reads this column back and treats
                // it as a `WaitResultWrapper`, so a raw payload here made `waited.result`
                // undefined and any workflow touching it crash (scraper-run, 2026-11-27).
                await this.storage.updateWaitState(wait.workflowId, {
                    status: 'completed',
                    result: { timeout: false, result },
                    completedAt: new Date()
                });
            }
        }

        return completedWaits;
    }

    async checkCompletion<T = any>(callId: string, ctx: WaitHandlerContext): Promise<ExternalApiResult<T> | null> {
        const waitState = await this.storage.getWaitState<'external-api'>(ctx.workflowId!);
        if (!waitState || waitState.type !== 'external-api' || waitState.id !== callId) return null;

        const logger = ctx.logger || this.logger
        logger.addToContext({ workflowId: ctx.workflowId, callId })
        const options = waitState.options as WaitOptionsForType<'external-api'>;

        try {
            logger.info('wait handler request', { url: options.url, method: options.method })

            // Make the HTTP request
            const response = await this.httpClient!.request(options.method, options.url, {
                headers: options.headers,
                body: options.body
            });

            logger.info('wait handler response', { status: response.statusCode })

            // Reconstruct the response handler from stored source code
            // SECURITY WARNING: This uses new Function() which can execute arbitrary code.
            // Only simple, validated handler functions should be stored.
            const responseHandler = new Function('response', `return (${options.responseHandlerSource})(response);`);

            // Call the reconstructed response handler
            let handlerResult
            try {
                handlerResult = responseHandler(response) as ExternalApiWaitReturn<unknown>;
            } catch (error) {
                logger.error('error from responseHandler', { error: (error as Error).message, stack: (error as Error).stack })
                // if the response handler throw an error, dont retry
                return {
                    type: 'external-api',
                    apiCallId: callId,
                    statusCode: 0,
                    headers: {},
                    body: null,
                    attemptCount: options.attemptCount || 1,
                    completedAt: new Date(),
                    error: 'responseHandler throw error',
                    errorData: { originalError: error instanceof Error ? error.message : String(error) }
                };
            }

            logger.info('wait handler response parsed', { handlerResultType: handlerResult.type })
            if (handlerResult.type === 'final' && handlerResult.error) {
                logger.error('wait handler response error', { error: handlerResult.error, data: handlerResult.errorData })
            }

            if (handlerResult.type === 'final') {
                return {
                    type: 'external-api',
                    apiCallId: callId,
                    statusCode: response.statusCode,
                    headers: response.headers,
                    body: response.body,
                    attemptCount: (options.attemptCount || 0) + 1,
                    completedAt: new Date(),
                    data: handlerResult.data as any,
                    error: handlerResult.error,
                    errorData: handlerResult.errorData
                };
            } else {
                // type === 'wait' - update for next attempt
                const newAttemptCount = (options.attemptCount || 0) + 1;

                // Check if we've exceeded max retries (maxRetries is total attempts allowed, so > maxRetries means exceeded)
                if (options.maxRetries && newAttemptCount > options.maxRetries) {
                    // logger.debug('wait retry count exceeded', { newAttemptCount, maxRetries: options.maxRetries })
                    return {
                        type: 'external-api',
                        apiCallId: callId,
                        statusCode: response.statusCode,
                        headers: response.headers,
                        body: response.body,
                        attemptCount: newAttemptCount,
                        completedAt: new Date(),
                        error: 'Max retries exceeded',
                        errorData: { maxRetries: options.maxRetries, finalStatusCode: response.statusCode }
                    };
                }

                // Update wait state options for next attempt
                const retryDelayMs = handlerResult.retryDelayMs || this.defaultCheckIntervalMs;
                const nextCheckAt = new Date(Date.now() + retryDelayMs);
                // logger.debug('wait received', { newAttemptCount, retryDelayMs, nextCheckAt })
                await this.storage.updateWaitState(ctx.workflowId!, {
                    options: {
                        ...options,
                        attemptCount: newAttemptCount,
                        nextCheckAt
                    }
                });

                return null; // Continue waiting
            }
        } catch (error) {

            // Network or other error - could be retried or fail
            const newAttemptCount = (options.attemptCount || 0) + 1;

            logger.error('wait handler response error', { workflowId: ctx.workflowId, waitId: callId, error: (error as Error).message, stack: (error as Error).stack, options, newAttemptCount })
            if (options.maxRetries && newAttemptCount > options.maxRetries) {
                return {
                    type: 'external-api',
                    apiCallId: callId,
                    statusCode: 0,
                    headers: {},
                    body: null,
                    attemptCount: options.attemptCount || 1,
                    completedAt: new Date(),
                    error: 'Request failed after max retries',
                    errorData: { originalError: error instanceof Error ? error.message : String(error) }
                };
            }

            // Update wait state options for retry
            const nextCheckAt = new Date(Date.now() + this.defaultCheckIntervalMs);
            await this.storage.updateWaitState(ctx.workflowId!, {
                options: {
                    ...options,
                    attemptCount: newAttemptCount,
                    nextCheckAt
                }
            });

            return null; // Continue waiting
        }
    }

    async setupWait<T = any>(callId: string, options: ExternalApiWaitOptions<T>, ctx: WaitHandlerContext):
        Promise<{ skipWorkerWaitState: true, waitStateOptions: Record<string, any> }> {

        const initialDelayMs = options.initialDelayMs || 0;
        const nextCheckAt = new Date(Date.now() + initialDelayMs);

        // SECURITY WARNING: Function serialization with eval() is inherently risky.
        // Only simple, synchronous functions without external dependencies should be used.
        // The responseHandler is serialized to enable database storage and process restart recovery.
        const responseHandlerSource = options.responseHandler.toString();

        // Return wait state options for the worker to use, instead of creating the wait state directly
        return {
            skipWorkerWaitState: true,
            waitStateOptions: {
                method: options.method,
                url: options.url,
                headers: options.headers,
                body: options.body,
                responseHandlerSource,  // Store serialized function
                maxRetries: options.maxRetries || 3,
                attemptCount: 0,
                nextCheckAt
            }
        };
    }

    async cancelWait(callId: string, ctx: WaitHandlerContext): Promise<void> {
        await this.storage.deleteWaitState(ctx.workflowId!);
    }
}
