import { describe, it, expect } from 'vitest';
import { WorkflowHelper } from './workflow-helper';
import { WorkflowInstance, WorkflowStatus } from './workflow';

describe('WorkflowHelper', () => {
    const createMockWorkflowInstance = (status: WorkflowStatus): WorkflowInstance => ({
        id: 'test-workflow-id',
        name: 'test-workflow',
        status,
        data: {},
        retryCount: 0,
        retryDelayMs: 1000,
        createdAt: new Date(),
        updatedAt: new Date()
    });

    describe('getFinalStatuses', () => {
        it('should return the correct final statuses', () => {
            const instance = createMockWorkflowInstance('pending');

            const finalStatuses = WorkflowHelper.getFinalStatuses();

            expect(finalStatuses).toEqual(['aborted', 'completed', 'failed']);
        });
    });

    describe('isStatusFinal', () => {
        it('should return true for final statuses', () => {
            const finalStatuses: WorkflowStatus[] = ['aborted', 'completed', 'failed'];

            finalStatuses.forEach(status => {
                const instance = createMockWorkflowInstance(status);
                expect(WorkflowHelper.isStatusFinal(instance.status)).toBe(true);
            });
        });

        it('should return false for non-final statuses', () => {
            const nonFinalStatuses: WorkflowStatus[] = ['pending', 'running', 'retry', 'waiting'];

            nonFinalStatuses.forEach(status => {
                const instance = createMockWorkflowInstance(status);

                expect(WorkflowHelper.isStatusFinal(instance.status)).toBe(false);
            });
        });
    });

    describe('isFinalStatusSuccsess', () => {
        it('should return undefined for non-final statuses', () => {
            const nonFinalStatuses: WorkflowStatus[] = ['pending', 'running', 'retry', 'waiting'];

            nonFinalStatuses.forEach(status => {
                const instance = createMockWorkflowInstance(status);

                expect(WorkflowHelper.isFinalStatusSuccsess(instance.status)).toBeUndefined();
            });
        });

        it('should return true for completed status', () => {
            const instance = createMockWorkflowInstance('completed');

            expect(WorkflowHelper.isFinalStatusSuccsess(instance.status)).toBe(true);
        });

        it('should return false for failed status', () => {
            const instance = createMockWorkflowInstance('failed');

            expect(WorkflowHelper.isFinalStatusSuccsess(instance.status)).toBe(false);
        });

        it('should return false for aborted status', () => {
            const instance = createMockWorkflowInstance('aborted');

            expect(WorkflowHelper.isFinalStatusSuccsess(instance.status)).toBe(false);
        });
    });
});
