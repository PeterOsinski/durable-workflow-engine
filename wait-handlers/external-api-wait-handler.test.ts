import { describe, it, expect, beforeEach, vi, MockedFunction, afterAll } from 'vitest';
import { z } from 'zod';
import { ExternalApiWaitHandler, ExternalApiWaitOptions } from './external-api-wait-handler';
import { MockWorkflowStorage } from '../storage/mock/mock';
import { HttpClient } from '../../utils/httpClient';

// Mock fetch globally
global.fetch = vi.fn();

describe('ExternalApiWaitHandler', () => {
    let mockStorage: MockWorkflowStorage;
    let mockHttpClient: HttpClient;
    let handler: ExternalApiWaitHandler;
    let mockFetch: MockedFunction<typeof fetch>;

    beforeEach(() => {
        mockStorage = new MockWorkflowStorage();
        mockHttpClient = {
            request: vi.fn()
        };
        handler = new ExternalApiWaitHandler(mockStorage, mockHttpClient);
        mockFetch = global.fetch as MockedFunction<typeof fetch>;
        mockFetch.mockClear();
    });

    describe('basic functionality', () => {
        it('should register with correct type', () => {
            expect(handler.type).toBe('external-api');
        });

        it('should have default check interval', () => {
            expect(handler.getCheckInterval()).toBe(30 * 1000); // 30 seconds
        });
    });

    describe('setupWait', () => {
        it('should return API call configuration options', async () => {
            const schema = z.object({ id: z.number(), name: z.string() });
            const options: ExternalApiWaitOptions<{ id: number; name: string }> = {
                method: 'GET',
                url: 'https://api.example.com/users/123',
                schema,
                responseHandler: (response) => {
                    if (response.statusCode === 200) {
                        return { type: 'final', data: response.body };
                    } else {
                        return { type: 'final', error: 'API error' };
                    }
                }
            };

            const setupResult = await handler.setupWait('call-1', options, { workflowId: 'wf-1' });

            // Verify setupWait returns the expected options
            expect(setupResult).toBeDefined();
            expect(setupResult).toHaveProperty('skipWorkerWaitState', true);
            expect(setupResult).toHaveProperty('waitStateOptions');
            expect(setupResult!.waitStateOptions.method).toBe('GET');
            expect(setupResult!.waitStateOptions.url).toBe('https://api.example.com/users/123');
            expect(setupResult!.waitStateOptions.responseHandlerSource).toContain('response.statusCode === 200');
        });

        it('should handle initial delay in returned options', async () => {
            const schema = z.object({ status: z.string() });
            const options: ExternalApiWaitOptions<{ status: string }> = {
                method: 'GET',
                url: 'https://api.example.com/status',
                schema,
                initialDelayMs: 5000,
                responseHandler: (response) => ({ type: 'final', data: response.body })
            };

            const beforeSetup = new Date();
            const setupResult = await handler.setupWait('call-1', options, { workflowId: 'wf-1' });
            const afterSetup = new Date();

            // Verify the nextCheckAt is set correctly in the returned options
            expect(setupResult!.waitStateOptions.nextCheckAt.getTime()).toBeGreaterThanOrEqual(beforeSetup.getTime() + 5000);
            expect(setupResult!.waitStateOptions.nextCheckAt.getTime()).toBeLessThanOrEqual(afterSetup.getTime() + 5000);
        });
    });

    describe('checkCompletion', () => {
        it('should make HTTP request and return result when successful', async () => {
            // Setup mock response
            (mockHttpClient.request as any).mockResolvedValueOnce({
                statusCode: 200,
                headers: { 'content-type': 'application/json' },
                body: { id: 123, name: 'John' }
            });

            const schema = z.object({ id: z.number(), name: z.string() });
            const options: ExternalApiWaitOptions<{ id: number; name: string }> = {
                method: 'GET',
                url: 'https://api.example.com/users/123',
                schema,
                responseHandler: (response) => {
                    if (response.statusCode === 200) {
                        return { type: 'final', data: response.body };
                    } else {
                        return { type: 'final', error: 'API error' };
                    }
                }
            };

            // Setup wait and create wait state manually
            const setupResult = await handler.setupWait('call-1', options, { workflowId: 'wf-1' });
            await mockStorage.createWaitState('wf-1', {
                type: 'external-api',
                id: 'call-1',
                options: setupResult!.waitStateOptions
            });

            const result = await handler.checkCompletion('call-1', { workflowId: 'wf-1' });

            expect(result).toBeDefined();
            expect(result!.type).toBe('external-api');
            expect(result!.apiCallId).toBe('call-1');
            expect(result!.statusCode).toBe(200);
            expect(result!.data).toEqual({ id: 123, name: 'John' });
            expect(result!.attemptCount).toBe(1);

            // Verify HttpClient was called correctly
            expect(mockHttpClient.request).toHaveBeenCalledWith('GET', 'https://api.example.com/users/123', {
                headers: undefined,
                body: undefined
            });
        });

        it('should handle error responses', async () => {
            (mockHttpClient.request as any).mockResolvedValueOnce({
                statusCode: 404,
                headers: { 'content-type': 'application/json' },
                body: { error: 'Not found' }
            });

            const schema = z.object({ id: z.number() });
            const options: ExternalApiWaitOptions<{ id: number }> = {
                method: 'GET',
                url: 'https://api.example.com/users/999',
                schema,
                responseHandler: (response) => {
                    if (response.statusCode === 200) {
                        return { type: 'final', data: response.body };
                    } else {
                        return { type: 'final', error: 'User not found', errorData: { statusCode: response.statusCode } };
                    }
                }
            };

            // Setup wait and create wait state manually
            const setupResult = await handler.setupWait('call-1', options, { workflowId: 'wf-1' });
            await mockStorage.createWaitState('wf-1', {
                type: 'external-api',
                id: 'call-1',
                options: setupResult!.waitStateOptions
            });

            const result = await handler.checkCompletion('call-1', { workflowId: 'wf-1' });

            expect(result).toBeDefined();
            expect(result!.type).toBe('external-api');
            expect(result!.statusCode).toBe(404);
            expect(result!.error).toBe('User not found');
            expect(result!.errorData).toEqual({ statusCode: 404 });
            expect(result!.data).toBeUndefined();
        });

        it('should continue waiting when response handler returns wait', async () => {
            (mockHttpClient.request as any).mockResolvedValueOnce({
                statusCode: 202,
                headers: { 'content-type': 'application/json' },
                body: { status: 'processing' }
            });

            const schema = z.object({ status: z.string() });
            const options: ExternalApiWaitOptions<{ status: string }> = {
                method: 'GET',
                url: 'https://api.example.com/job/123',
                schema,
                responseHandler: (response) => {
                    if (response.statusCode === 200) {
                        return { type: 'final', data: response.body };
                    } else if (response.statusCode === 202) {
                        return { type: 'wait', retryDelayMs: 5000 };
                    } else {
                        return { type: 'final', error: 'Job failed' };
                    }
                }
            };

            // Setup wait and create wait state manually
            const setupResult = await handler.setupWait('call-1', options, { workflowId: 'wf-1' });
            await mockStorage.createWaitState('wf-1', {
                type: 'external-api',
                id: 'call-1',
                options: setupResult!.waitStateOptions
            });

            const result = await handler.checkCompletion('call-1', { workflowId: 'wf-1' });

            // Should return null (continue waiting)
            expect(result).toBeNull();

            // Verify retry delay was updated in wait state
            const updatedWaitState = await mockStorage.getWaitState('wf-1');
            expect(updatedWaitState!.options.attemptCount).toBe(1);
            const expectedNextCheck = new Date(Date.now() + 5000);
            expect(updatedWaitState!.options.nextCheckAt.getTime()).toBeGreaterThanOrEqual(expectedNextCheck.getTime() - 100);
            expect(updatedWaitState!.options.nextCheckAt.getTime()).toBeLessThanOrEqual(expectedNextCheck.getTime() + 100);
        });

        it('should handle network errors', async () => {
            (mockHttpClient.request as any).mockRejectedValueOnce(new Error('Network timeout'));

            const schema = z.object({ result: z.string() });
            const options: ExternalApiWaitOptions<{ result: string }> = {
                method: 'GET',
                url: 'https://api.example.com/test',
                schema,
                maxRetries: 3,
                responseHandler: (response) => ({ type: 'final', data: response.body })
            };

            // Setup wait and create wait state manually
            const setupResult = await handler.setupWait('call-1', options, { workflowId: 'wf-1' });
            await mockStorage.createWaitState('wf-1', {
                type: 'external-api',
                id: 'call-1',
                options: setupResult!.waitStateOptions
            });

            const result = await handler.checkCompletion('call-1', { workflowId: 'wf-1' });

            // Should continue waiting on first failure
            expect(result).toBeNull();

            // Check that attempt count was incremented in wait state
            const updatedWaitState = await mockStorage.getWaitState('wf-1');
            expect(updatedWaitState!.options.attemptCount).toBe(1);
        });

        it('should fail after max retries on network errors', async () => {
            (mockHttpClient.request as any).mockRejectedValue(new Error('Network timeout'));

            const schema = z.object({ result: z.string() });
            const options: ExternalApiWaitOptions<{ result: string }> = {
                method: 'GET',
                url: 'https://api.example.com/test',
                schema,
                maxRetries: 2,
                responseHandler: (response) => ({ type: 'final', data: response.body })
            };

            // Setup wait and create wait state manually
            const setupResult = await handler.setupWait('call-1', options, { workflowId: 'wf-1' });
            await mockStorage.createWaitState('wf-1', {
                type: 'external-api',
                id: 'call-1',
                options: setupResult!.waitStateOptions
            });

            // First attempt - should continue waiting
            let result = await handler.checkCompletion('call-1', { workflowId: 'wf-1' });
            expect(result).toBeNull();

            // Second attempt - should continue waiting
            result = await handler.checkCompletion('call-1', { workflowId: 'wf-1' });
            expect(result).toBeNull();

            // Third attempt - should fail
            result = await handler.checkCompletion('call-1', { workflowId: 'wf-1' });
            expect(result).toBeDefined();
            expect(result!.error).toBe('Request failed after max retries');
            expect(result!.statusCode).toBe(0);
        });

        it('should validate response data with Zod schema', async () => {
            (mockHttpClient.request as any).mockResolvedValueOnce({
                statusCode: 200,
                headers: { 'content-type': 'application/json' },
                body: { id: 123, name: 'John' }
            });

            const schema = z.object({ id: z.number(), name: z.string() });
            const options: ExternalApiWaitOptions<{ id: number; name: string }> = {
                method: 'GET',
                url: 'https://api.example.com/users/123',
                schema,
                responseHandler: (response) => ({ type: 'final', data: response.body })
            };

            // Setup wait and create wait state manually
            const setupResult = await handler.setupWait('call-1', options, { workflowId: 'wf-1' });
            await mockStorage.createWaitState('wf-1', {
                type: 'external-api',
                id: 'call-1',
                options: setupResult!.waitStateOptions
            });

            const result = await handler.checkCompletion('call-1', { workflowId: 'wf-1' });

            expect(result).toBeDefined();
            expect(result!.data).toEqual({ id: 123, name: 'John' });
        });
    });

    describe('cancelWait', () => {
        it('should remove wait state', async () => {
            const schema = z.object({ status: z.string() });
            const options: ExternalApiWaitOptions<{ status: string }> = {
                method: 'GET',
                url: 'https://api.example.com/test',
                schema,
                responseHandler: (response) => ({ type: 'final', data: response.body })
            };

            // Setup wait and create wait state manually
            const setupResult = await handler.setupWait('call-1', options, { workflowId: 'wf-1' });
            await mockStorage.createWaitState('wf-1', {
                type: 'external-api',
                id: 'call-1',
                options: setupResult!.waitStateOptions
            });

            // Verify wait state exists
            let waitState = await mockStorage.getWaitState('wf-1');
            expect(waitState).toBeDefined();

            // Cancel wait
            await handler.cancelWait('call-1', { workflowId: 'wf-1' });

            // Verify wait state was removed
            waitState = await mockStorage.getWaitState('wf-1');
            expect(waitState).toBeNull();
        });
    });
});
