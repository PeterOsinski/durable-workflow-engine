import { describe, it, expect, beforeEach, vi } from 'vitest';
import { waitRegistry, WaitType, WorkflowGroupResult, isWaitResultWrapper } from './wait-registry';

describe('WaitRegistry', () => {
    beforeEach(() => {
        // Clear registry between tests
        (waitRegistry as any).handlers.clear();
    });

    describe('register', () => {
        it('should register a wait handler', () => {
            const mockHandler = {
                type: 'workflow-group' as WaitType,
                checkCompletion: vi.fn(),
                setupWait: vi.fn(),
                getTimeoutSeconds: vi.fn().mockReturnValue(3600)
            };

            waitRegistry.register(mockHandler);

            expect(waitRegistry.get('workflow-group')).toBe(mockHandler);
        });

        it('should allow registering multiple handlers', () => {
            const handler1 = {
                type: 'workflow-group' as WaitType,
                checkCompletion: vi.fn(),
                setupWait: vi.fn(),
                getTimeoutSeconds: vi.fn().mockReturnValue(3600)
            };

            const handler2 = {
                type: 'external-api' as WaitType,
                checkCompletion: vi.fn(),
                setupWait: vi.fn(),
                getTimeoutSeconds: vi.fn().mockReturnValue(300)
            };

            waitRegistry.register(handler1);
            waitRegistry.register(handler2);

            expect(waitRegistry.get('workflow-group')).toBe(handler1);
            expect(waitRegistry.get('external-api')).toBe(handler2);
            expect(waitRegistry.getAllTypes()).toEqual(['workflow-group', 'external-api']);
        });
    });

    describe('get', () => {
        it('should return registered handler', () => {
            const mockHandler = {
                type: 'workflow-group' as WaitType,
                checkCompletion: vi.fn(),
                setupWait: vi.fn(),
                getTimeoutSeconds: vi.fn().mockReturnValue(3600)
            };

            waitRegistry.register(mockHandler);

            expect(waitRegistry.get('workflow-group')).toBe(mockHandler);
        });

        it('should return undefined for unregistered type', () => {
            expect(waitRegistry.get('external-api')).toBeUndefined();
        });
    });

    describe('getAllTypes', () => {
        it('should return all registered types', () => {
            expect(waitRegistry.getAllTypes()).toEqual([]);

            const handler1 = {
                type: 'workflow-group' as WaitType,
                checkCompletion: vi.fn(),
                setupWait: vi.fn(),
                getTimeoutSeconds: vi.fn().mockReturnValue(3600)
            };

            waitRegistry.register(handler1);
            expect(waitRegistry.getAllTypes()).toEqual(['workflow-group']);
        });
    });
});

describe('WorkflowGroupResult type', () => {
    it('should have correct structure', () => {
        const result: WorkflowGroupResult = {
            type: 'workflow-group',
            groupId: 'group-123',
            totalTasks: 5,
            completedTasks: 3,
            failedTasks: 1,
            status: 'active',
            memberWorkflows: []
        };

        expect(result.type).toBe('workflow-group');
        expect(result.groupId).toBe('group-123');
        expect(result.totalTasks).toBe(5);
        expect(result.completedTasks).toBe(3);
        expect(result.failedTasks).toBe(1);
        expect(result.status).toBe('active');
        expect(result.memberWorkflows).toEqual([]);
    });
});

describe('isWaitResultWrapper', () => {
    it('accepts a timeout wrapper', () => {
        expect(isWaitResultWrapper({ timeout: true, timeoutAt: new Date() })).toBe(true);
    });

    it('accepts a result wrapper', () => {
        expect(isWaitResultWrapper({ timeout: false, result: { type: 'external-api' } })).toBe(true);
    });

    it('rejects a bare ExternalApiResult', () => {
        // The shape `external-api-wait-handler.checkPendingWaits` used to persist, which made
        // `waited.result` undefined and crashed scraper-run on 2026-11-27.
        expect(isWaitResultWrapper({
            type: 'external-api',
            apiCallId: 'job-1',
            statusCode: 200,
            headers: {},
            body: { status: 'completed' },
            attemptCount: 3,
            completedAt: new Date(),
        })).toBe(false);
    });

    it('rejects a WorkflowGroupResult, which has its own timeout flag', () => {
        const group: WorkflowGroupResult = {
            type: 'workflow-group',
            groupId: 'g-1',
            totalTasks: 1,
            completedTasks: 1,
            failedTasks: 0,
            status: 'completed',
            timeout: true,
            memberWorkflows: [],
        } as WorkflowGroupResult;
        expect(isWaitResultWrapper(group)).toBe(false);
    });

    it('rejects null and primitives', () => {
        expect(isWaitResultWrapper(null)).toBe(false);
        expect(isWaitResultWrapper(undefined)).toBe(false);
        expect(isWaitResultWrapper('done')).toBe(false);
    });
});
