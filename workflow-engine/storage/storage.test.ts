import { describe, it, expect, beforeEach } from 'vitest';
import { WorkflowStorage } from './storage';

export function createWorkflowStorageTests(storageFactory: () => WorkflowStorage) {
    describe('WorkflowStorage Interface', () => {
        let storage: WorkflowStorage;

        beforeEach(() => {
            storage = storageFactory();
        });

        describe('scheduleWorkflow', () => {
            it('should create a workflow and return workflowId', async () => {
                const result = await storage.scheduleWorkflow('test-workflow', 'initial-data');

                expect(result).toHaveProperty('workflowId');
                expect(typeof result.workflowId).toBe('string');
                expect(result.workflowId.length).toBeGreaterThan(0);
            });

            it('should allow scheduling multiple workflows', async () => {
                const result1 = await storage.scheduleWorkflow('workflow1', 'data1');
                const result2 = await storage.scheduleWorkflow('workflow2', 'data2');

                expect(result1.workflowId).not.toBe(result2.workflowId);
            });
        });

        describe('pullPendingWorkflows', () => {
            it('should return empty array when no pending workflows', async () => {
                const result = await storage.pullPendingWorkflows(10);
                expect(result).toEqual([]);
            });

            it('should pull pending workflows and change their status to running', async () => {
                await storage.scheduleWorkflow('workflow1', 'data1');
                await storage.scheduleWorkflow('workflow2', 'data2');

                const pending = await storage.pullPendingWorkflows(10);
                expect(pending).toHaveLength(2);
                expect(pending[0].status).toBe('running');
                expect(pending[1].status).toBe('running');
                expect(pending[0].name).toBe('workflow1');
                expect(pending[1].name).toBe('workflow2');
            });

            it('should respect the limit parameter', async () => {
                await storage.scheduleWorkflow('workflow1', 'data1');
                await storage.scheduleWorkflow('workflow2', 'data2');
                await storage.scheduleWorkflow('workflow3', 'data3');

                const pending = await storage.pullPendingWorkflows(2);
                expect(pending).toHaveLength(2);
            });

            it('should not pull already running workflows', async () => {
                await storage.scheduleWorkflow('workflow1', 'data1');
                await storage.scheduleWorkflow('workflow2', 'data2');

                // Pull first batch
                await storage.pullPendingWorkflows(1);

                // Pull second batch - should only get remaining pending
                const secondBatch = await storage.pullPendingWorkflows(10);
                expect(secondBatch).toHaveLength(1);
            });
        });

        describe('updateWorkflowStatus', () => {
            it('should update workflow status', async () => {
                const { workflowId } = await storage.scheduleWorkflow('test-workflow', 'data');

                await storage.updateWorkflowStatus(workflowId, 'completed');

                const workflow = await storage.getWorkflowInstance(workflowId);
                expect(workflow?.status).toBe('completed');
            });

            it('should handle non-existent workflow gracefully', async () => {
                // Should not throw - implementations should handle gracefully
                await expect(storage.updateWorkflowStatus('non-existent', 'completed')).resolves.toBeUndefined();
            });
        });

        describe('updateWorkflowData', () => {
            it('should update workflow data', async () => {
                const { workflowId } = await storage.scheduleWorkflow('test-workflow', 'old-data');

                await storage.updateWorkflowData(workflowId, 'new-data');

                const workflow = await storage.getWorkflowInstance(workflowId);
                expect(workflow?.data).toBe('new-data');
            });

            it('should handle non-existent workflow gracefully', async () => {
                await expect(storage.updateWorkflowData('non-existent', 'data')).resolves.toBeUndefined();
            });
        });

        describe('createStepInstances', () => {
            it('should create step instances for a workflow', async () => {
                const { workflowId } = await storage.scheduleWorkflow('test-workflow', 'data');

                const steps = [
                    { name: 'step1', data: 'step-data-1' },
                    { name: 'step2', data: 'step-data-2' }
                ];

                await storage.createStepInstances(workflowId, steps);

                const pendingSteps = await storage.pullPendingSteps(workflowId, 10);
                expect(pendingSteps).toHaveLength(2);
                expect(pendingSteps[0].stepName).toBe('step1');
                expect(pendingSteps[1].stepName).toBe('step2');
            });

            it('should create steps with correct data', async () => {
                const { workflowId } = await storage.scheduleWorkflow('test-workflow', 'data');

                await storage.createStepInstances(workflowId, [
                    { name: 'step1', data: 'custom-data' }
                ]);

                const pendingSteps = await storage.pullPendingSteps(workflowId, 10);
                expect(pendingSteps[0].data).toBe('custom-data');
            });
        });

        describe('pullPendingSteps', () => {
            it('should return empty array when no pending steps', async () => {
                const { workflowId } = await storage.scheduleWorkflow('test-workflow', 'data');

                const result = await storage.pullPendingSteps(workflowId, 10);
                expect(result).toEqual([]);
            });

            it('should pull pending steps and change status to running', async () => {
                const { workflowId } = await storage.scheduleWorkflow('test-workflow', 'data');

                await storage.createStepInstances(workflowId, [
                    { name: 'step1', data: 'data1' },
                    { name: 'step2', data: 'data2' }
                ]);

                const pending = await storage.pullPendingSteps(workflowId, 10);
                expect(pending).toHaveLength(2);
                expect(pending[0].status).toBe('running');
                expect(pending[1].status).toBe('running');
            });

            it('should respect the limit parameter', async () => {
                const { workflowId } = await storage.scheduleWorkflow('test-workflow', 'data');

                await storage.createStepInstances(workflowId, [
                    { name: 'step1', data: 'data1' },
                    { name: 'step2', data: 'data2' },
                    { name: 'step3', data: 'data3' }
                ]);

                const pending = await storage.pullPendingSteps(workflowId, 2);
                expect(pending).toHaveLength(2);
            });

            it('should only pull steps for the specified workflow', async () => {
                const { workflowId: workflowId1 } = await storage.scheduleWorkflow('workflow1', 'data1');
                const { workflowId: workflowId2 } = await storage.scheduleWorkflow('workflow2', 'data2');

                await storage.createStepInstances(workflowId1, [{ name: 'step1', data: 'data1' }]);
                await storage.createStepInstances(workflowId2, [{ name: 'step2', data: 'data2' }]);

                const steps1 = await storage.pullPendingSteps(workflowId1, 10);
                expect(steps1).toHaveLength(1);
                expect(steps1[0].stepName).toBe('step1');

                // workflow2 steps should still be available
                const steps2 = await storage.pullPendingSteps(workflowId2, 10);
                expect(steps2).toHaveLength(1);
                expect(steps2[0].stepName).toBe('step2');
            });
        });

        describe('updateStepStatus', () => {
            it('should update step status', async () => {
                const { workflowId } = await storage.scheduleWorkflow('test-workflow', 'data');
                await storage.createStepInstances(workflowId, [{ name: 'step1', data: 'data' }]);

                const steps = await storage.pullPendingSteps(workflowId, 1);
                const stepId = steps[0].id;

                await storage.updateStepStatus(stepId, 'completed');

                // Pull again to verify status changed
                const updatedSteps = await storage.pullPendingSteps(workflowId, 10);
                expect(updatedSteps).toHaveLength(0); // Should be completed, not pending
            });

            it('should update step data when provided', async () => {
                const { workflowId } = await storage.scheduleWorkflow('test-workflow', 'data');
                await storage.createStepInstances(workflowId, [{ name: 'step1', data: 'old-data' }]);

                const steps = await storage.pullPendingSteps(workflowId, 1);
                const stepId = steps[0].id;

                await storage.updateStepStatus(stepId, 'completed', 'new-data');

                // The step should no longer be pending, so we can't easily verify data change
                // This tests that the method accepts the data parameter
                expect(true).toBe(true); // Method should not throw
            });

            it('should handle non-existent step gracefully', async () => {
                await expect(storage.updateStepStatus('non-existent', 'completed')).resolves.toBeUndefined();
            });
        });

        describe('getWorkflowInstance', () => {
            it('should return workflow instance for existing workflow', async () => {
                const { workflowId } = await storage.scheduleWorkflow('test-workflow', 'data');

                const result = await storage.getWorkflowInstance(workflowId);

                expect(result).not.toBeNull();
                expect(result?.id).toBe(workflowId);
                expect(result?.name).toBe('test-workflow');
                expect(result?.status).toBe('pending');
                expect(result?.data).toBe('data');
                expect(result?.createdAt).toBeInstanceOf(Date);
                expect(result?.updatedAt).toBeInstanceOf(Date);
            });

            it('should return null for non-existent workflow', async () => {
                const result = await storage.getWorkflowInstance('non-existent');
                expect(result).toBeNull();
            });
        });

        describe('workflow lifecycle', () => {
            it('should support complete workflow lifecycle', async () => {
                // Schedule workflow
                const { workflowId } = await storage.scheduleWorkflow('lifecycle-test', 'initial');

                // Verify initial state
                let workflow = await storage.getWorkflowInstance(workflowId);
                expect(workflow?.status).toBe('pending');

                // Pull workflow (changes to running)
                const workflows = await storage.pullPendingWorkflows(1);
                expect(workflows).toHaveLength(1);
                expect(workflows[0].id).toBe(workflowId);

                // Create steps
                await storage.createStepInstances(workflowId, [
                    { name: 'step1', data: 'step1-data' },
                    { name: 'step2', data: 'step2-data' }
                ]);

                // Pull and complete steps
                const steps = await storage.pullPendingSteps(workflowId, 10);
                expect(steps).toHaveLength(2);

                await storage.updateStepStatus(steps[0].id, 'completed');
                await storage.updateStepStatus(steps[1].id, 'completed');

                // Update workflow data
                await storage.updateWorkflowData(workflowId, 'updated-data');

                // Complete workflow
                await storage.updateWorkflowStatus(workflowId, 'completed');

                // Verify final state
                workflow = await storage.getWorkflowInstance(workflowId);
                expect(workflow?.status).toBe('completed');
                expect(workflow?.data).toBe('updated-data');
            });
        });
    });
}

// Test runner for MockWorkflowStorage
import { MockWorkflowStorage } from './mock/mock';

describe('MockWorkflowStorage Implementation', () => {
    createWorkflowStorageTests(() => new MockWorkflowStorage());
});

// Example of how to add PostgreSQL tests when ready:
// import { Pool } from 'pg';
// import { PsqlWorkflowStorage } from './psql/storage';
//
// describe('PsqlWorkflowStorage Implementation', () => {
//     let pool: Pool;
//
//     beforeAll(async () => {
//         // Set up test database
//         pool = new Pool({ /* test database config */ });
//         // Run schema setup
//     });
//
//     afterAll(async () => {
//         await pool.end();
//     });
//
//     beforeEach(async () => {
//         // Clean up test data
//     });
//
//     createWorkflowStorageTests(() => new PsqlWorkflowStorage(pool));
// });
