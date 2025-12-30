import { describe, it, expect, beforeEach } from 'vitest';
import { randomUUID } from 'crypto';
import { WorkflowStorage } from './storage';

export function createWorkflowStorageAtomicTests(storageFactory: () => WorkflowStorage) {
    describe('WorkflowStorage Interface (Atomic Operations)', () => {
        let storage: WorkflowStorage;

        beforeEach(() => {
            storage = storageFactory();
        });

        describe('scheduleWorkflowWithSteps', () => {
            it('should create a workflow with steps atomically and return workflowId', async () => {
                const steps = [
                    { name: 'step1', data: { step: 1 } },
                    { name: 'step2', data: { step: 2 } }
                ];

                const result = await storage.scheduleWorkflowWithSteps('test-workflow', { initial: 'data' }, steps);

                expect(result).toHaveProperty('workflowId');
                expect(typeof result.workflowId).toBe('string');
                expect(result.workflowId.length).toBeGreaterThan(0);

                // Verify workflow was created
                const workflow = await storage.getWorkflowInstance(result.workflowId);
                expect(workflow?.name).toBe('test-workflow');
                expect(workflow?.data).toEqual({ initial: 'data' });

                // Verify steps were created
                const workflowSteps = await storage.getWorkflowSteps(result.workflowId);
                expect(workflowSteps).toHaveLength(2);
                expect(workflowSteps.map(s => s.stepName).sort()).toEqual(['step1', 'step2']);
            });

            it('should allow scheduling multiple workflows with steps', async () => {
                const steps1 = [{ name: 'step1', data: { workflow: 1 } }];
                const steps2 = [{ name: 'step2', data: { workflow: 2 } }];

                const result1 = await storage.scheduleWorkflowWithSteps('workflow1', { data: 1 }, steps1);
                const result2 = await storage.scheduleWorkflowWithSteps('workflow2', { data: 2 }, steps2);

                expect(result1.workflowId).not.toBe(result2.workflowId);

                // Verify both workflows and their steps
                const workflow1 = await storage.getWorkflowInstance(result1.workflowId);
                const workflow2 = await storage.getWorkflowInstance(result2.workflowId);
                expect(workflow1?.name).toBe('workflow1');
                expect(workflow2?.name).toBe('workflow2');

                const steps1Result = await storage.getWorkflowSteps(result1.workflowId);
                const steps2Result = await storage.getWorkflowSteps(result2.workflowId);
                expect(steps1Result).toHaveLength(1);
                expect(steps2Result).toHaveLength(1);
            });

            it('should store customId when provided', async () => {
                const customId = 'my-custom-id-123';
                const steps = [{ name: 'step1', data: { data: 'test' } }];

                const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', { data: 'test' }, steps, { customId });

                const workflow = await storage.getWorkflowInstance(workflowId);
                expect(workflow?.customId).toBe(customId);
            });

            it('should allow customId to be undefined', async () => {
                const steps = [{ name: 'step1', data: { data: 'test' } }];

                const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', { data: 'test' }, steps, undefined);

                const workflow = await storage.getWorkflowInstance(workflowId);
                expect(workflow?.customId).toBeUndefined();
            });

            it('should store executeAfter when provided', async () => {
                const executeAfter = new Date(Date.now() + 60000); // 1 minute from now
                const steps = [{ name: 'step1', data: { data: 'test' } }];

                const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', { data: 'test' }, steps, { executeAfter });

                const workflow = await storage.getWorkflowInstance(workflowId);
                expect(workflow?.executeAfter).toEqual(executeAfter);
            });

            it('should allow executeAfter to be undefined', async () => {
                const steps = [{ name: 'step1', data: { data: 'test' } }];

                const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', { data: 'test' }, steps, undefined);

                const workflow = await storage.getWorkflowInstance(workflowId);
                expect(workflow?.executeAfter).toBeUndefined();
            });

            it('should store traceId when provided', async () => {
                const traceId = '550e8400-e29b-41d4-a716-446655440000'; // Valid UUID
                const steps = [{ name: 'step1', data: { data: 'test' } }];

                const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', { data: 'test' }, steps, { traceId });

                const workflow = await storage.getWorkflowInstance(workflowId);
                expect(workflow?.traceId).toBe(traceId);
            });

            it('should allow traceId to be undefined', async () => {
                const steps = [{ name: 'step1', data: { data: 'test' } }];

                const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', { data: 'test' }, steps, undefined);

                const workflow = await storage.getWorkflowInstance(workflowId);
                expect(workflow?.traceId).toBeUndefined();
            });

            it('should create steps with correct data', async () => {
                const steps = [
                    { name: 'step1', data: { custom: 'data1' } },
                    { name: 'step2', data: { custom: 'data2' } }
                ];

                const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', { data: 'test' }, steps);

                const workflowSteps = await storage.getWorkflowSteps(workflowId);
                expect(workflowSteps).toHaveLength(2);

                const step1 = workflowSteps.find(s => s.stepName === 'step1');
                const step2 = workflowSteps.find(s => s.stepName === 'step2');

                expect(step1?.data).toEqual({ custom: 'data1' });
                expect(step2?.data).toEqual({ custom: 'data2' });
            });

            it('should auto-generate sequential order_index values', async () => {
                const steps = [
                    { name: 'first-step', data: { order: 1 } },
                    { name: 'second-step', data: { order: 2 } },
                    { name: 'third-step', data: { order: 3 } }
                ];

                const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', { data: 'test' }, steps);

                const workflowSteps = await storage.getWorkflowSteps(workflowId);
                expect(workflowSteps).toHaveLength(3);
                expect(workflowSteps[0].stepName).toBe('first-step');
                expect(workflowSteps[1].stepName).toBe('second-step');
                expect(workflowSteps[2].stepName).toBe('third-step');
            });

            it('should respect explicit order_index values when provided', async () => {
                const steps = [
                    { name: 'step-c', data: { pos: 3 }, orderIndex: 2 },
                    { name: 'step-a', data: { pos: 1 }, orderIndex: 0 },
                    { name: 'step-b', data: { pos: 2 }, orderIndex: 1 }
                ];

                const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', { data: 'test' }, steps);

                const workflowSteps = await storage.getWorkflowSteps(workflowId);
                expect(workflowSteps).toHaveLength(3);

                expect(workflowSteps[0].stepName).toBe('step-a');
                expect(workflowSteps[1].stepName).toBe('step-b');
                expect(workflowSteps[2].stepName).toBe('step-c');
            });

            it('should handle mixed auto-generated and explicit order_index values', async () => {
                const steps = [
                    { name: 'auto-step-1', data: { type: 'auto' } }, // orderIndex: 0 (auto)
                    { name: 'explicit-step', data: { type: 'explicit' }, orderIndex: 5 }, // orderIndex: 5 (explicit)
                    { name: 'auto-step-2', data: { type: 'auto' } }  // orderIndex: 2 (auto)
                ];

                const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', { data: 'test' }, steps);

                const workflowSteps = await storage.getWorkflowSteps(workflowId);
                expect(workflowSteps).toHaveLength(3);

                expect(workflowSteps[0].stepName).toBe('auto-step-1'); // orderIndex: 0
                expect(workflowSteps[1].stepName).toBe('auto-step-2'); // orderIndex: 2
                expect(workflowSteps[2].stepName).toBe('explicit-step'); // orderIndex: 5
            });

            it('should handle empty steps array', async () => {
                const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', { data: 'test' }, []);

                const workflow = await storage.getWorkflowInstance(workflowId);
                expect(workflow?.name).toBe('test-workflow');

                const workflowSteps = await storage.getWorkflowSteps(workflowId);
                expect(workflowSteps).toHaveLength(0);
            });
        });

        describe('pullPendingWorkflows (with atomic scheduling)', () => {
            it('should pull workflows created with scheduleWorkflowWithSteps', async () => {
                const steps = [{ name: 'step1', data: { data: 1 } }];
                await storage.scheduleWorkflowWithSteps('workflow1', { data: 1 }, steps);

                const pending = await storage.pullPendingWorkflows(10);
                expect(pending).toHaveLength(1);
                expect(pending[0].status).toBe('running');
                expect(pending[0].name).toBe('workflow1');
            });

            it('should pull workflows with their steps available immediately', async () => {
                const steps = [
                    { name: 'step1', data: { step: 1 } },
                    { name: 'step2', data: { step: 2 } }
                ];
                const { workflowId } = await storage.scheduleWorkflowWithSteps('workflow1', { data: 1 }, steps);

                // Pull workflow
                const workflows = await storage.pullPendingWorkflows(1);
                expect(workflows).toHaveLength(1);

                // Steps should be immediately available
                const pendingSteps = await storage.pullPendingSteps(workflowId, 10);
                expect(pendingSteps).toHaveLength(2);
                expect(pendingSteps[0].status).toBe('running');
                expect(pendingSteps[1].status).toBe('running');
            });
        });

        describe('pullPendingSteps (with atomic scheduling)', () => {
            it('should pull steps created with scheduleWorkflowWithSteps', async () => {
                const steps = [
                    { name: 'step1', data: { data: 1 } },
                    { name: 'step2', data: { data: 2 } }
                ];
                const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', { data: 'test' }, steps);

                const pendingSteps = await storage.pullPendingSteps(workflowId, 10);
                expect(pendingSteps).toHaveLength(2);
                expect(pendingSteps[0].status).toBe('running');
                expect(pendingSteps[1].status).toBe('running');
            });

            it('should pull steps in order_index order', async () => {
                const steps = [
                    { name: 'step-3', data: { order: 3 }, orderIndex: 2 },
                    { name: 'step-1', data: { order: 1 }, orderIndex: 0 },
                    { name: 'step-2', data: { order: 2 }, orderIndex: 1 }
                ];
                const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', { data: 'test' }, steps);

                // Pull steps one by one and verify order
                const firstStep = await storage.pullPendingSteps(workflowId, 1);
                expect(firstStep).toHaveLength(1);
                expect(firstStep[0].stepName).toBe('step-1');

                const secondStep = await storage.pullPendingSteps(workflowId, 1);
                expect(secondStep).toHaveLength(1);
                expect(secondStep[0].stepName).toBe('step-2');

                const thirdStep = await storage.pullPendingSteps(workflowId, 1);
                expect(thirdStep).toHaveLength(1);
                expect(thirdStep[0].stepName).toBe('step-3');
            });
        });

        describe('workflow lifecycle (with atomic scheduling)', () => {
            it('should support complete workflow lifecycle with atomic scheduling', async () => {
                // Schedule workflow with steps atomically
                const steps = [
                    { name: 'step1', data: { step: 1 } },
                    { name: 'step2', data: { step: 2 } }
                ];
                const { workflowId } = await storage.scheduleWorkflowWithSteps('lifecycle-test', { initial: 'data' }, steps);

                // Verify initial state
                let workflow = await storage.getWorkflowInstance(workflowId);
                expect(workflow?.status).toBe('pending');

                // Pull workflow (changes to running)
                const workflows = await storage.pullPendingWorkflows(1);
                expect(workflows).toHaveLength(1);
                expect(workflows[0].id).toBe(workflowId);

                // Pull and complete steps
                const pulledSteps = await storage.pullPendingSteps(workflowId, 10);
                expect(pulledSteps).toHaveLength(2);

                await storage.updateStepStatus(pulledSteps[0].id, 'completed');
                await storage.updateStepStatus(pulledSteps[1].id, 'completed');

                // Update workflow data
                await storage.updateWorkflowData(workflowId, { updated: 'data' });

                // Complete workflow
                await storage.updateWorkflowStatus(workflowId, 'completed');

                // Verify final state
                workflow = await storage.getWorkflowInstance(workflowId);
                expect(workflow?.status).toBe('completed');
                expect(workflow?.data).toEqual({ updated: 'data' });
            });

            it('should prevent race condition - workflow and steps created atomically', async () => {
                // This test verifies that the atomic operation prevents the race condition
                // where workflow could be completed before steps are created

                const steps = [{ name: 'only-step', data: { data: 'test' } }];
                const { workflowId } = await storage.scheduleWorkflowWithSteps('race-test', { data: 'test' }, steps);

                // Immediately try to pull workflow and steps
                const workflows = await storage.pullPendingWorkflows(1);
                expect(workflows).toHaveLength(1);

                // Steps should be available immediately since they were created atomically
                const pendingSteps = await storage.pullPendingSteps(workflowId, 10);
                expect(pendingSteps).toHaveLength(1);
                expect(pendingSteps[0].stepName).toBe('only-step');

                // Complete the step and workflow
                await storage.updateStepStatus(pendingSteps[0].id, 'completed');
                await storage.updateWorkflowStatus(workflowId, 'completed');

                // Verify final state
                const workflow = await storage.getWorkflowInstance(workflowId);
                expect(workflow?.status).toBe('completed');

                const workflowSteps = await storage.getWorkflowSteps(workflowId);
                expect(workflowSteps).toHaveLength(1);
                expect(workflowSteps[0].status).toBe('completed');
            });
        });

        describe('mixed workflow creation patterns', () => {
            it('should handle workflows created with both old and new methods', async () => {
                // Create workflow with old method (deprecated)
                const { workflowId: oldWorkflowId } = await storage.scheduleWorkflow('old-method', { data: 'old' });

                // Create workflow with new atomic method
                const steps = [{ name: 'atomic-step', data: { data: 'atomic' } }];
                const { workflowId: newWorkflowId } = await storage.scheduleWorkflowWithSteps('new-method', { data: 'new' }, steps);

                // Both should be pullable
                const workflows = await storage.pullPendingWorkflows(10);
                expect(workflows).toHaveLength(2);

                const workflowNames = workflows.map(w => w.name).sort();
                expect(workflowNames).toEqual(['new-method', 'old-method']);

                // Old workflow should have no steps initially
                const oldSteps = await storage.getWorkflowSteps(oldWorkflowId);
                expect(oldSteps).toHaveLength(0);

                // New workflow should have steps immediately
                const newSteps = await storage.getWorkflowSteps(newWorkflowId);
                expect(newSteps).toHaveLength(1);
                expect(newSteps[0].stepName).toBe('atomic-step');
            });
        });
    });
}

// Test runner for MockWorkflowStorage
import { MockWorkflowStorage } from './mock/mock';

describe('MockWorkflowStorage Implementation (Atomic Operations)', () => {
    createWorkflowStorageAtomicTests(() => new MockWorkflowStorage());
});

// PostgreSQL tests are in a separate file: psql/storage-atomic.test.ts
// This allows running PostgreSQL tests independently when the database is available
