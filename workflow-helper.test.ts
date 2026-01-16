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
            const helper = new WorkflowHelper(instance);

            const finalStatuses = helper.getFinalStatuses();

            expect(finalStatuses).toEqual(['aborted', 'completed', 'failed']);
        });
    });

    describe('isStatusFinal', () => {
        it('should return true for final statuses', () => {
            const finalStatuses: WorkflowStatus[] = ['aborted', 'completed', 'failed'];

            finalStatuses.forEach(status => {
                const instance = createMockWorkflowInstance(status);
                const helper = new WorkflowHelper(instance);

                expect(helper.isStatusFinal()).toBe(true);
            });
        });

        it('should return false for non-final statuses', () => {
            const nonFinalStatuses: WorkflowStatus[] = ['pending', 'running', 'retry', 'waiting'];

            nonFinalStatuses.forEach(status => {
                const instance = createMockWorkflowInstance(status);
                const helper = new WorkflowHelper(instance);

                expect(helper.isStatusFinal()).toBe(false);
            });
        });
    });

    describe('isFinalStatusSuccsess', () => {
        it('should return undefined for non-final statuses', () => {
            const nonFinalStatuses: WorkflowStatus[] = ['pending', 'running', 'retry', 'waiting'];

            nonFinalStatuses.forEach(status => {
                const instance = createMockWorkflowInstance(status);
                const helper = new WorkflowHelper(instance);

                expect(helper.isFinalStatusSuccsess()).toBeUndefined();
            });
        });

        it('should return true for completed status', () => {
            const instance = createMockWorkflowInstance('completed');
            const helper = new WorkflowHelper(instance);

            expect(helper.isFinalStatusSuccsess()).toBe(true);
        });

        it('should return false for failed status', () => {
            const instance = createMockWorkflowInstance('failed');
            const helper = new WorkflowHelper(instance);

            expect(helper.isFinalStatusSuccsess()).toBe(false);
        });

        it('should return false for aborted status', () => {
            const instance = createMockWorkflowInstance('aborted');
            const helper = new WorkflowHelper(instance);

            expect(helper.isFinalStatusSuccsess()).toBe(false);
        });
    });
});
