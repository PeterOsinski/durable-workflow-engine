import { z } from 'zod';
import { WaitHandler, ExternalApiResult, WaitOptions, WaitHandlerContext, CompletedWait } from '../wait-registry';
import { WorkflowStorage } from '../storage/storage';

export interface ExternalApiCall<T = any> {
    id: string;
    workflowId: string;
    method: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH' | 'HEAD' | 'OPTIONS';
    url: string;
    headers?: Record<string, string>;
    body?: any;
    schema: z.ZodSchema<T>;
    responseHandler: (response: {
        statusCode: number;
        headers: Record<string, string>;
        body: any;
    }) =>
        | { type: 'final', data?: T, error?: string, errorData?: Record<string, unknown> }
        | { type: 'wait', retryDelayMs?: number };
    maxRetries?: number;
    attemptCount: number;
    nextCheckAt: Date;
    createdAt: Date;
}

export interface ExternalApiWaitState {
    method: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH' | 'HEAD' | 'OPTIONS';
    url: string;
    headers?: Record<string, string>;
    body?: any;
    schema: z.ZodSchema<any>;
    responseHandler: (response: {
        statusCode: number;
        headers: Record<string, string>;
        body: any;
    }) =>
        | { type: 'final', data?: any, error?: string, errorData?: Record<string, unknown> }
        | { type: 'wait', retryDelayMs?: number };
    maxRetries?: number;
    attemptCount: number;
    nextCheckAt: Date;
}

export interface ExternalApiWaitOptions<T = any> extends WaitOptions {
    method: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH' | 'HEAD' | 'OPTIONS';
    url: string;
    headers?: Record<string, string>;
    body?: any;
    schema: z.ZodSchema<T>;
    responseHandler: (response: {
        statusCode: number;
        headers: Record<string, string>;
        body: any;
    }) =>
        | { type: 'final', data?: T, error?: string, errorData?: Record<string, unknown> }
        | { type: 'wait', retryDelayMs?: number };
    maxRetries?: number;
    initialDelayMs?: number;
}

export class ExternalApiWaitHandler implements WaitHandler<'external-api'> {
    readonly type = 'external-api';

    constructor(
        private storage: WorkflowStorage,
        private defaultCheckIntervalMs: number = 30 * 1000, // Default 30 seconds
        private httpClient?: {
            request: (method: string, url: string, options?: {
                headers?: Record<string, string>;
                body?: any;
            }) => Promise<{
                statusCode: number;
                headers: Record<string, string>;
                body: any;
            }>;
        }
    ) {
        // Default HTTP client using fetch
        this.httpClient = this.httpClient || {
            request: async (method: string, url: string, options: { headers?: Record<string, string>; body?: any } = {}) => {
                const response = await fetch(url, {
                    method,
                    headers: {
                        'Content-Type': 'application/json',
                        ...options.headers
                    },
                    body: options.body ? JSON.stringify(options.body) : undefined
                });

                const headers: Record<string, string> = {};
                response.headers.forEach((value, key) => {
                    headers[key] = value;
                });

                let body: any;
                const contentType = response.headers.get('content-type');
                if (contentType && contentType.includes('application/json')) {
                    body = await response.json();
                } else {
                    body = await response.text();
                }

                return {
                    statusCode: response.status,
                    headers,
                    body
                };
            }
        };
    }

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
                // Mark wait state as completed
                await this.storage.updateWaitState(wait.workflowId, {
                    status: 'completed',
                    result,
                    completedAt: new Date()
                });
            }
        }

        return completedWaits;
    }

    async checkCompletion<T = any>(callId: string, ctx: WaitHandlerContext): Promise<ExternalApiResult<T> | null> {
        const waitState = await this.storage.getWaitState(ctx.workflowId!);
        if (!waitState || waitState.type !== 'external-api' || waitState.id !== callId) return null;

        const options = waitState.options;

        try {
            // Make the HTTP request
            const response = await this.httpClient!.request(options.method, options.url, {
                headers: options.headers,
                body: options.body
            });

            // Call the user's response handler
            const handlerResult = options.responseHandler(response);

            if (handlerResult.type === 'final') {
                // Validate data with Zod schema if provided
                let validatedData: T | undefined;
                if (handlerResult.data !== undefined) {
                    validatedData = options.schema.parse(handlerResult.data);
                }

                return {
                    type: 'external-api',
                    apiCallId: callId,
                    statusCode: response.statusCode,
                    headers: response.headers,
                    body: response.body,
                    attemptCount: options.attemptCount + 1,
                    completedAt: new Date(),
                    data: validatedData,
                    error: handlerResult.error,
                    errorData: handlerResult.errorData
                };
            } else {
                // type === 'wait' - update for next attempt
                const newAttemptCount = options.attemptCount + 1;

                // Check if we've exceeded max retries (maxRetries is total attempts allowed, so > maxRetries means exceeded)
                if (options.maxRetries && newAttemptCount > options.maxRetries) {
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
            const newAttemptCount = options.attemptCount + 1;

            if (options.maxRetries && newAttemptCount > options.maxRetries) {
                return {
                    type: 'external-api',
                    apiCallId: callId,
                    statusCode: 0,
                    headers: {},
                    body: null,
                    attemptCount: newAttemptCount,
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

    async setupWait<T = any>(callId: string, options: ExternalApiWaitOptions<T>, ctx: WaitHandlerContext): Promise<void> {
        const initialDelayMs = options.initialDelayMs || 0;
        const nextCheckAt = new Date(Date.now() + initialDelayMs);

        // Create a wait state for workflow management with all handler data in options
        await this.storage.createWaitState(ctx.workflowId!, {
            type: 'external-api',
            id: callId,
            timeoutAt: options.timeoutSeconds ? new Date(Date.now() + options.timeoutSeconds * 1000) : undefined,
            options: {
                method: options.method,
                url: options.url,
                headers: options.headers,
                body: options.body,
                schema: options.schema,
                responseHandler: options.responseHandler,
                maxRetries: options.maxRetries,
                attemptCount: 0,
                nextCheckAt
            }
        });
    }

    async cancelWait(callId: string, ctx: WaitHandlerContext): Promise<void> {
        await this.storage.deleteWaitState(ctx.workflowId!);
    }
}
