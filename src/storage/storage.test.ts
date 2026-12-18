import { describe, it, expect, beforeEach } from 'vitest';
import { randomUUID } from 'crypto';
import { WorkflowStorage } from './storage';
import { WorkflowHelper } from '../workflow-helper';

export function createWorkflowStorageTests(storageFactory: () => WorkflowStorage) {
    describe('WorkflowStorage Interface', () => {
        let storage: WorkflowStorage;

        beforeEach(() => {
            storage = storageFactory();
        });

        describe('scheduleWorkflowWithSteps', () => {
            it('should create a workflow and return workflowId', async () => {
                const result = await storage.scheduleWorkflowWithSteps('test-workflow', { initial: 'data' }, [], undefined);

                expect(result).toHaveProperty('workflowId');
                expect(typeof result.workflowId).toBe('string');
                expect(result.workflowId.length).toBeGreaterThan(0);
            });

            it('should allow scheduling multiple workflows', async () => {
                const result1 = await storage.scheduleWorkflowWithSteps('workflow1', { data: 1 }, [], undefined);
                const result2 = await storage.scheduleWorkflowWithSteps('workflow2', { data: 2 }, [], undefined);

                expect(result1.workflowId).not.toBe(result2.workflowId);
            });

            it('should store customId when provided', async () => {
                const customId = 'my-custom-id-123';
                const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', { data: 'test' }, [], { customId });

                const workflow = await storage.getWorkflowInstance(workflowId);
                expect(workflow?.customId).toBe(customId);
            });

            it('should allow customId to be undefined', async () => {
                const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', { data: 'test' }, [], undefined);

                const workflow = await storage.getWorkflowInstance(workflowId);
                expect(workflow?.customId).toBeUndefined();
            });

            it('should store executeAfter when provided', async () => {
                const executeAfter = new Date(Date.now() + 60000); // 1 minute from now
                const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', { data: 'test' }, [], { executeAfter });

                const workflow = await storage.getWorkflowInstance(workflowId);
                expect(workflow?.executeAfter).toEqual(executeAfter);
            });

            it('should allow executeAfter to be undefined', async () => {
                const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', { data: 'test' }, [], undefined);

                const workflow = await storage.getWorkflowInstance(workflowId);
                expect(workflow?.executeAfter).toBeUndefined();
            });

            it('should store traceId when provided', async () => {
                const traceId = '550e8400-e29b-41d4-a716-446655440000'; // Valid UUID
                const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', { data: 'test' }, [], { traceId });

                const workflow = await storage.getWorkflowInstance(workflowId);
                expect(workflow?.traceId).toBe(traceId);
            });

            it('should allow traceId to be undefined', async () => {
                const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', { data: 'test' }, [], undefined);

                const workflow = await storage.getWorkflowInstance(workflowId);
                expect(workflow?.traceId).toBeUndefined();
            });
        });

        describe('pullPendingWorkflows', () => {
            it('should return empty array when no pending workflows', async () => {
                const result = await storage.pullPendingWorkflows(10);
                expect(result).toEqual([]);
            });

            it('should pull pending workflows and change their status to running', async () => {
                await storage.scheduleWorkflowWithSteps('workflow1', { data: 1 }, [], undefined);
                await storage.scheduleWorkflowWithSteps('workflow2', { data: 2 }, [], undefined);

                const pending = await storage.pullPendingWorkflows(10);
                expect(pending).toHaveLength(2);
                expect(pending[0].status).toBe('running');
                expect(pending[1].status).toBe('running');
                expect(pending[0].name).toBe('workflow1');
                expect(pending[1].name).toBe('workflow2');
            });

            it('should respect the limit parameter', async () => {
                await storage.scheduleWorkflowWithSteps('workflow1', { data: 1 }, [], undefined);
                await storage.scheduleWorkflowWithSteps('workflow2', { data: 2 }, [], undefined);
                await storage.scheduleWorkflowWithSteps('workflow3', { data: 3 }, [], undefined);

                const pending = await storage.pullPendingWorkflows(2);
                expect(pending).toHaveLength(2);
            });

            it('should not pull already running workflows', async () => {
                await storage.scheduleWorkflowWithSteps('workflow1', { data: 1 }, [], undefined);
                await storage.scheduleWorkflowWithSteps('workflow2', { data: 2 }, [], undefined);

                // Pull first batch
                await storage.pullPendingWorkflows(1);

                // Pull second batch - should only get remaining pending
                const secondBatch = await storage.pullPendingWorkflows(10);
                expect(secondBatch).toHaveLength(1);
            });

            it('should not pull workflows with future executeAfter', async () => {
                const futureDate = new Date(Date.now() + 60000); // 1 minute from now
                await storage.scheduleWorkflowWithSteps('workflow1', { data: 1 }, [], { executeAfter: futureDate });
                await storage.scheduleWorkflowWithSteps('workflow2', { data: 2 }, [], undefined); // No executeAfter

                const pending = await storage.pullPendingWorkflows(10);
                expect(pending).toHaveLength(1);
                expect(pending[0].name).toBe('workflow2');
            });

            it('should pull workflows with past executeAfter', async () => {
                const pastDate = new Date(Date.now() - 60000); // 1 minute ago
                await storage.scheduleWorkflowWithSteps('workflow1', { data: 1 }, [], { executeAfter: pastDate });
                await storage.scheduleWorkflowWithSteps('workflow2', { data: 2 }, [], undefined); // No executeAfter

                const pending = await storage.pullPendingWorkflows(10);
                expect(pending).toHaveLength(2);
                expect(pending.map(w => w.name).sort()).toEqual(['workflow1', 'workflow2']);
            });

            it('should pull workflows with null executeAfter', async () => {
                await storage.scheduleWorkflowWithSteps('workflow1', { data: 1 }, [], { executeAfter: undefined });
                await storage.scheduleWorkflowWithSteps('workflow2', { data: 2 }, [], undefined); // No options

                const pending = await storage.pullPendingWorkflows(10);
                expect(pending).toHaveLength(2);
            });

            it('should handle exact current time boundary for executeAfter', async () => {
                const now = new Date();
                // Schedule workflow with executeAfter exactly at current time
                await storage.scheduleWorkflowWithSteps('workflow1', { data: 1 }, [], { executeAfter: now });

                // Should pull the workflow since executeAfter <= NOW()
                const pending = await storage.pullPendingWorkflows(10);
                expect(pending).toHaveLength(1);
                expect(pending[0].name).toBe('workflow1');
            });

            it('should handle multiple workflows with different executeAfter times', async () => {
                const pastTime = new Date(Date.now() - 60000); // 1 minute ago
                const futureTime = new Date(Date.now() + 60000); // 1 minute from now
                const now = new Date();

                await storage.scheduleWorkflowWithSteps('past', { data: 1 }, [], { executeAfter: pastTime });
                await storage.scheduleWorkflowWithSteps('future', { data: 2 }, [], { executeAfter: futureTime });
                await storage.scheduleWorkflowWithSteps('now', { data: 3 }, [], { executeAfter: now });
                await storage.scheduleWorkflowWithSteps('none', { data: 4 }, [], undefined); // No executeAfter

                const pending = await storage.pullPendingWorkflows(10);
                expect(pending).toHaveLength(3); // past, now, and none should be pulled
                const names = pending.map(w => w.name).sort();
                expect(names).toEqual(['none', 'now', 'past']);
            });

            it('should correctly handle NULL executeAfter values in query', async () => {
                // Schedule workflows with explicit undefined executeAfter
                await storage.scheduleWorkflowWithSteps('workflow1', { data: 1 }, [], { executeAfter: undefined });
                await storage.scheduleWorkflowWithSteps('workflow2', { data: 2 }, [], undefined); // No options object

                const pending = await storage.pullPendingWorkflows(10);
                expect(pending).toHaveLength(2);
                expect(pending.map(w => w.name).sort()).toEqual(['workflow1', 'workflow2']);
            });

            it('should work correctly with lease expiration and executeAfter combined', async () => {
                const pastTime = new Date(Date.now() - 60000);
                const futureTime = new Date(Date.now() + 60000);

                // Schedule workflows
                await storage.scheduleWorkflowWithSteps('past', { data: 1 }, [], { executeAfter: pastTime });
                await storage.scheduleWorkflowWithSteps('future', { data: 2 }, [], { executeAfter: futureTime });

                // Pull once to mark as running and set lease
                const firstPull = await storage.pullPendingWorkflows(10);
                expect(firstPull).toHaveLength(1);
                expect(firstPull[0].name).toBe('past');

                // Immediately try to pull again - should not get the workflow back due to lease
                const secondPull = await storage.pullPendingWorkflows(10);
                expect(secondPull).toHaveLength(0);

                // But future workflow should still not be available
                const thirdPull = await storage.pullPendingWorkflows(10);
                expect(thirdPull).toHaveLength(0);
            });

            it('should handle executeAfter with very old dates', async () => {
                const veryOldDate = new Date('2000-01-01');
                await storage.scheduleWorkflowWithSteps('old', { data: 1 }, [], { executeAfter: veryOldDate });

                const pending = await storage.pullPendingWorkflows(10);
                expect(pending).toHaveLength(1);
                expect(pending[0].name).toBe('old');
            });

            it('should handle executeAfter with far future dates', async () => {
                const farFutureDate = new Date('2050-01-01');
                await storage.scheduleWorkflowWithSteps('future', { data: 1 }, [], { executeAfter: farFutureDate });

                const pending = await storage.pullPendingWorkflows(10);
                expect(pending).toHaveLength(0);
            });

            it('should pull workflows with expired leases', async () => {
                // Schedule and pull a workflow to make it running with a lease
                await storage.scheduleWorkflowWithSteps('lease-test', { data: 1 }, [], undefined);
                const firstPull = await storage.pullPendingWorkflows(1);
                expect(firstPull).toHaveLength(1);
                expect(firstPull[0].status).toBe('running');

                // Verify it has a lease and can't be pulled again immediately
                const workflowId = firstPull[0].id;
                const workflow = await storage.getWorkflowInstance(workflowId);
                expect(workflow?.leasedUntil).toBeDefined();

                const secondPull = await storage.pullPendingWorkflows(10);
                expect(secondPull).toHaveLength(0);

                // Simulate lease expiration by extending it to past time
                const pastTime = new Date(Date.now() - 60000); // 1 minute ago
                await storage.extendWorkflowLease(workflowId, pastTime);

                // Now the workflow should be available for lease takeover
                const thirdPull = await storage.pullPendingWorkflows(10);
                expect(thirdPull).toHaveLength(1);
                expect(thirdPull[0].id).toBe(workflowId);
                expect(thirdPull[0].status).toBe('running');
            });

            it('should pull higher priority workflows first', async () => {
                await storage.scheduleWorkflowWithSteps('low', { data: 1 }, [], { priority: 1 });
                await storage.scheduleWorkflowWithSteps('high', { data: 2 }, [], { priority: 9 });
                await storage.scheduleWorkflowWithSteps('mid', { data: 3 }, [], { priority: 5 });

                const pending = await storage.pullPendingWorkflows(10);
                expect(pending.map(w => w.name)).toEqual(['high', 'mid', 'low']);
            });

            it('should break priority ties by creation order', async () => {
                await storage.scheduleWorkflowWithSteps('first', { data: 1 }, [], { priority: 5 });
                await storage.scheduleWorkflowWithSteps('second', { data: 2 }, [], { priority: 5 });
                await storage.scheduleWorkflowWithSteps('third', { data: 3 }, [], { priority: 5 });

                const pending = await storage.pullPendingWorkflows(10);
                expect(pending.map(w => w.name)).toEqual(['first', 'second', 'third']);
            });

            it('should default priority to normal (5) when omitted', async () => {
                const { workflowId } = await storage.scheduleWorkflowWithSteps('no-priority', { data: 1 }, [], undefined);

                const workflow = await storage.getWorkflowInstance(workflowId);
                expect(workflow?.priority).toBe(5);
            });

            it('should store enum priority labels as numeric values', async () => {
                const { workflowId } = await storage.scheduleWorkflowWithSteps('high-priority', { data: 1 }, [], { priority: 'high' });

                const workflow = await storage.getWorkflowInstance(workflowId);
                expect(workflow?.priority).toBe(10);
            });

            it('should preserve explicit priority 0 (lowest)', async () => {
                await storage.scheduleWorkflowWithSteps('lowest', { data: 1 }, [], { priority: 0 });
                await storage.scheduleWorkflowWithSteps('normal', { data: 2 }, [], undefined);

                const pending = await storage.pullPendingWorkflows(10);
                expect(pending.map(w => w.name)).toEqual(['normal', 'lowest']);
                expect(pending.find(w => w.name === 'lowest')?.priority).toBe(0);
            });

            it('should set started_at timestamp when pulling pending workflows', async () => {
                // Schedule a workflow
                await storage.scheduleWorkflowWithSteps('timestamp-test', { data: 1 }, [], undefined);

                // Verify started_at is initially undefined
                const workflowId = (await storage.pullPendingWorkflows(1))[0].id;
                let workflow = await storage.getWorkflowInstance(workflowId);
                expect(workflow?.startedAt).toBeInstanceOf(Date);
                expect(workflow?.status).toBe('running');

                const startedAt = workflow?.startedAt;
                expect(startedAt).toBeDefined();

                // Verify started_at is not overwritten on subsequent pulls
                // First extend lease to past to allow re-pulling
                const pastTime = new Date(Date.now() - 60000);
                await storage.extendWorkflowLease(workflowId, pastTime);

                // Pull again - should not change started_at
                await storage.pullPendingWorkflows(10);
                workflow = await storage.getWorkflowInstance(workflowId);
                expect(workflow?.startedAt).toEqual(startedAt);
            });
        });

        describe('updateWorkflowStatus', () => {
            it('should update workflow status', async () => {
                const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', { data: 'test' }, [], undefined);

                await storage.updateWorkflowStatus(workflowId, 'completed');

                const workflow = await storage.getWorkflowInstance(workflowId);
                expect(workflow?.status).toBe('completed');
            });

            it('should handle non-existent workflow gracefully', async () => {
                // Should not throw - implementations should handle gracefully
                await expect(storage.updateWorkflowStatus(randomUUID(), 'completed')).resolves.toBeUndefined();
            });

            describe('timestamp tracking', () => {
                it('should set startedAt when workflow status becomes running', async () => {
                    const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', { data: 'test' }, [], undefined);

                    // Initially should not have startedAt set
                    let workflow = await storage.getWorkflowInstance(workflowId);
                    expect(workflow?.startedAt).toBeUndefined();

                    // Change to running - should set startedAt
                    await storage.updateWorkflowStatus(workflowId, 'running');

                    workflow = await storage.getWorkflowInstance(workflowId);
                    expect(workflow?.status).toBe('running');
                    expect(workflow?.startedAt).toBeInstanceOf(Date);
                    expect(workflow?.finishedAt).toBeUndefined();

                    const startedAt = workflow?.startedAt;
                    expect(startedAt).toBeDefined();

                    // Change status again - startedAt should not be overwritten
                    await storage.updateWorkflowStatus(workflowId, 'waiting');

                    workflow = await storage.getWorkflowInstance(workflowId);
                    expect(workflow?.startedAt).toEqual(startedAt);
                });

                it('should set finishedAt when workflow status becomes final', async () => {
                    const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', { data: 'test' }, [], undefined);

                    // Initially should not have finishedAt set
                    let workflow = await storage.getWorkflowInstance(workflowId);
                    expect(workflow?.finishedAt).toBeUndefined();

                    // Change to completed - should set finishedAt
                    await storage.updateWorkflowStatus(workflowId, 'completed');

                    workflow = await storage.getWorkflowInstance(workflowId);
                    expect(workflow?.status).toBe('completed');
                    expect(workflow?.finishedAt).toBeInstanceOf(Date);

                    const finishedAt = workflow?.finishedAt;
                    expect(finishedAt).toBeDefined();

                    // Change status again - finishedAt should not be overwritten
                    await storage.updateWorkflowStatus(workflowId, 'running');

                    workflow = await storage.getWorkflowInstance(workflowId);
                    expect(workflow?.finishedAt).toEqual(finishedAt);
                });

                it('should set finishedAt for all final statuses', async () => {
                    const finalStatuses = WorkflowHelper.getFinalStatuses();

                    for (const finalStatus of finalStatuses) {
                        const { workflowId } = await storage.scheduleWorkflowWithSteps(`test-workflow-${finalStatus}`, { data: 'test' }, [], undefined);

                        await storage.updateWorkflowStatus(workflowId, finalStatus);

                        const workflow = await storage.getWorkflowInstance(workflowId);
                        expect(workflow?.status).toBe(finalStatus);
                        expect(workflow?.finishedAt).toBeInstanceOf(Date);
                    }
                });

                it('should allow setting both startedAt and finishedAt in sequence', async () => {
                    const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', { data: 'test' }, [], undefined);

                    // Set startedAt
                    await storage.updateWorkflowStatus(workflowId, 'running');
                    let workflow = await storage.getWorkflowInstance(workflowId);
                    expect(workflow?.startedAt).toBeInstanceOf(Date);
                    expect(workflow?.finishedAt).toBeUndefined();

                    // Set finishedAt
                    await storage.updateWorkflowStatus(workflowId, 'completed');
                    workflow = await storage.getWorkflowInstance(workflowId);
                    expect(workflow?.startedAt).toBeInstanceOf(Date);
                    expect(workflow?.finishedAt).toBeInstanceOf(Date);
                    expect(workflow!.startedAt!.getTime()).toBeLessThanOrEqual(workflow!.finishedAt!.getTime());
                });
            });
        });

        describe('updateWorkflowData', () => {
            it('should update workflow data', async () => {
                const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', { old: 'data' }, [], undefined);

                await storage.updateWorkflowData(workflowId, { new: 'data' });

                const workflow = await storage.getWorkflowInstance(workflowId);
                expect(workflow?.data).toEqual({ new: 'data' });
            });

            it('should handle non-existent workflow gracefully', async () => {
                await expect(storage.updateWorkflowData(randomUUID(), { data: 'test' })).resolves.toBeUndefined();
            });
        });



        describe('pullPendingSteps', () => {
            it('should return empty array when no pending steps', async () => {
                const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', { data: 'test' }, [], undefined);

                const result = await storage.pullPendingSteps(workflowId, 10);
                expect(result).toEqual([]);
            });

            it('should pull pending steps and change status to running', async () => {
                const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', { data: 'test' }, [
                    { name: 'step1', data: { data: 1 } },
                    { name: 'step2', data: { data: 2 } }
                ], undefined);

                const pending = await storage.pullPendingSteps(workflowId, 10);
                expect(pending).toHaveLength(2);
                expect(pending[0].status).toBe('running');
                expect(pending[1].status).toBe('running');
            });

            it('should respect the limit parameter', async () => {
                const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', { data: 'test' }, [
                    { name: 'step1', data: { data: 1 } },
                    { name: 'step2', data: { data: 2 } },
                    { name: 'step3', data: { data: 3 } }
                ], undefined);

                const pending = await storage.pullPendingSteps(workflowId, 2);
                expect(pending).toHaveLength(2);
            });

            it('should only pull steps for the specified workflow', async () => {
                const { workflowId: workflowId1 } = await storage.scheduleWorkflowWithSteps('workflow1', { data: 1 }, [
                    { name: 'step1', data: { data: 1 } }
                ], undefined);
                const { workflowId: workflowId2 } = await storage.scheduleWorkflowWithSteps('workflow2', { data: 2 }, [
                    { name: 'step2', data: { data: 2 } }
                ], undefined);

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
                const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', { data: 'test' }, [
                    { name: 'step1', data: { step: 1 } }
                ], undefined);

                const steps = await storage.pullPendingSteps(workflowId, 1);
                const stepId = steps[0].id;

                await storage.updateStepStatus(stepId, 'completed');

                // Pull again to verify status changed
                const updatedSteps = await storage.pullPendingSteps(workflowId, 10);
                expect(updatedSteps).toHaveLength(0); // Should be completed, not pending
            });

            it('should update step data when provided', async () => {
                const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', { data: 'test' }, [
                    { name: 'step1', data: { step: 1 } }
                ], undefined);

                const steps = await storage.pullPendingSteps(workflowId, 1);
                const stepId = steps[0].id;

                await storage.updateStepStatus(stepId, 'completed', { new: 'data' });

                // The step should no longer be pending, so we can't easily verify data change
                // This tests that the method accepts the data parameter
                expect(true).toBe(true); // Method should not throw
            });

            it('should handle non-existent step gracefully', async () => {
                await expect(storage.updateStepStatus(randomUUID(), 'completed')).resolves.toBeUndefined();
            });

            describe('timestamp tracking', () => {
                it('should set startedAt when step status becomes running', async () => {
                    const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', { data: 'test' }, [
                        { name: 'step1', data: { step: 1 } }
                    ], undefined);

                    const steps = await storage.pullPendingSteps(workflowId, 1);
                    const stepId = steps[0].id;

                    // Verify step is now running and has startedAt set
                    let allSteps = await storage.getWorkflowSteps(workflowId);
                    let step = allSteps.find(s => s.id === stepId);
                    expect(step?.status).toBe('running');
                    expect(step?.startedAt).toBeInstanceOf(Date);
                    expect(step?.finishedAt).toBeUndefined();

                    const startedAt = step?.startedAt;
                    expect(startedAt).toBeDefined();

                    // Change status again - startedAt should not be overwritten
                    await storage.updateStepStatus(stepId, 'waiting');

                    allSteps = await storage.getWorkflowSteps(workflowId);
                    step = allSteps.find(s => s.id === stepId);
                    expect(step?.startedAt).toEqual(startedAt);
                });

                it('should set finishedAt when step status becomes final', async () => {
                    const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', { data: 'test' }, [
                        { name: 'step1', data: { step: 1 } }
                    ], undefined);

                    const steps = await storage.pullPendingSteps(workflowId, 1);
                    const stepId = steps[0].id;

                    await storage.updateStepStatus(stepId, 'completed');

                    let allSteps = await storage.getWorkflowSteps(workflowId);
                    let step = allSteps.find(s => s.id === stepId);
                    expect(step?.status).toBe('completed');
                    expect(step?.finishedAt).toBeInstanceOf(Date);

                    const finishedAt = step?.finishedAt;
                    expect(finishedAt).toBeDefined();

                    // Change status again - finishedAt should not be overwritten
                    await storage.updateStepStatus(stepId, 'running');

                    allSteps = await storage.getWorkflowSteps(workflowId);
                    step = allSteps.find(s => s.id === stepId);
                    expect(step?.finishedAt).toEqual(finishedAt);
                });

                it('should set finishedAt for all final step statuses', async () => {
                    const finalStatuses = WorkflowHelper.getStepFinalStatuses();

                    for (const finalStatus of finalStatuses) {
                        const { workflowId } = await storage.scheduleWorkflowWithSteps(`test-workflow-${finalStatus}`, { data: 'test' }, [
                            { name: 'step1', data: { step: 1 } }
                        ], undefined);

                        const steps = await storage.pullPendingSteps(workflowId, 1);
                        const stepId = steps[0].id;

                        await storage.updateStepStatus(stepId, finalStatus);

                        const allSteps = await storage.getWorkflowSteps(workflowId);
                        const step = allSteps.find(s => s.id === stepId);
                        expect(step?.status).toBe(finalStatus);
                        expect(step?.finishedAt).toBeInstanceOf(Date);
                    }
                });

                it('should allow setting both startedAt and finishedAt in sequence', async () => {
                    const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', { data: 'test' }, [
                        { name: 'step1', data: { step: 1 } }
                    ], undefined);

                    const steps = await storage.pullPendingSteps(workflowId, 1);
                    const stepId = steps[0].id;

                    // Step should already have startedAt set from pullPendingSteps
                    let allSteps = await storage.getWorkflowSteps(workflowId);
                    let step = allSteps.find(s => s.id === stepId);
                    expect(step?.startedAt).toBeInstanceOf(Date);
                    expect(step?.finishedAt).toBeUndefined();

                    // Set finishedAt
                    await storage.updateStepStatus(stepId, 'completed');
                    allSteps = await storage.getWorkflowSteps(workflowId);
                    step = allSteps.find(s => s.id === stepId);
                    expect(step?.startedAt).toBeInstanceOf(Date);
                    expect(step?.finishedAt).toBeInstanceOf(Date);
                    expect(step!.startedAt!.getTime()).toBeLessThanOrEqual(step!.finishedAt!.getTime());
                });
            });
        });

        describe('updateStepData', () => {
            it('should update step data independently of status', async () => {
                const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', { data: 'test' }, [
                    { name: 'step1', data: { step: 1 } }
                ], undefined);

                const steps = await storage.pullPendingSteps(workflowId, 1);
                const stepId = steps[0].id;

                await storage.updateStepData(stepId, { updated: 'data', step: 2 });

                const allSteps = await storage.getWorkflowSteps(workflowId);
                const updated = allSteps.find(s => s.id === stepId);
                expect(updated?.data).toEqual({ updated: 'data', step: 2 });
            });

            it('should handle non-existent step gracefully', async () => {
                await expect(storage.updateStepData(randomUUID(), { data: 'test' })).resolves.toBeUndefined();
            });

            it('should not change step status', async () => {
                const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', { data: 'test' }, [
                    { name: 'step1', data: { step: 1 } }
                ], undefined);

                const steps = await storage.pullPendingSteps(workflowId, 1);
                const stepId = steps[0].id;
                const originalStatus = steps[0].status;

                await storage.updateStepData(stepId, { new: 'data' });

                const allSteps = await storage.getWorkflowSteps(workflowId);
                const updated = allSteps.find(s => s.id === stepId);
                expect(updated?.status).toBe(originalStatus);
            });
        });

        describe('getWorkflowInstance', () => {
            it('should return workflow instance for existing workflow', async () => {
                const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', { data: 'test' }, [], undefined);

                const result = await storage.getWorkflowInstance(workflowId);

                expect(result).not.toBeNull();
                expect(result?.id).toBe(workflowId);
                expect(result?.name).toBe('test-workflow');
                expect(result?.status).toBe('pending');
                expect(result?.data).toEqual({ data: 'test' });
                expect(result?.createdAt).toBeInstanceOf(Date);
                expect(result?.updatedAt).toBeInstanceOf(Date);
            });

            it('should return null for non-existent workflow', async () => {
                const result = await storage.getWorkflowInstance(randomUUID());
                expect(result).toBeNull();
            });
        });

        describe('getWorkflowInstancesByIds', () => {
            it('should return empty array for empty id list', async () => {
                const result = await storage.getWorkflowInstancesByIds([]);
                expect(result).toEqual([]);
            });

            it('should return workflow instances for existing ids', async () => {
                const { workflowId: id1 } = await storage.scheduleWorkflowWithSteps('wf-a', { data: 1 }, [], undefined);
                const { workflowId: id2 } = await storage.scheduleWorkflowWithSteps('wf-b', { data: 2 }, [], undefined);
                const { workflowId: id3 } = await storage.scheduleWorkflowWithSteps('wf-c', { data: 3 }, [], undefined);

                const result = await storage.getWorkflowInstancesByIds([id1, id3]);

                expect(result).toHaveLength(2);
                expect(result.map(w => w.id).sort()).toEqual([id1, id3].sort());
            });

            it('should omit non-existent ids', async () => {
                const { workflowId: id1 } = await storage.scheduleWorkflowWithSteps('wf-a', { data: 1 }, [], undefined);

                const result = await storage.getWorkflowInstancesByIds([id1, randomUUID()]);

                expect(result).toHaveLength(1);
                expect(result[0].id).toBe(id1);
            });
        });

        describe('getWorkflowSteps', () => {
            it('should return empty array when workflow has no steps', async () => {
                const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', { data: 'test' }, [], undefined);

                const result = await storage.getWorkflowSteps(workflowId);
                expect(result).toEqual([]);
            });

            it('should return all steps for a workflow', async () => {
                const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', { data: 'test' }, [
                    { name: 'step1', data: { step: 1 } },
                    { name: 'step2', data: { step: 2 } },
                    { name: 'step3', data: { step: 3 } }
                ], undefined);

                const steps = await storage.getWorkflowSteps(workflowId);
                expect(steps).toHaveLength(3);
                expect(steps.map(s => s.stepName).sort()).toEqual(['step1', 'step2', 'step3']);
                expect(steps[0].workflowId).toBe(workflowId);
                expect(steps[0].status).toBe('pending');
            });

            it('should filter steps by status when provided', async () => {
                const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', { data: 'test' }, [
                    { name: 'step1', data: { step: 1 } },
                    { name: 'step2', data: { step: 2 } },
                    { name: 'step3', data: { step: 3 } }
                ], undefined);

                // Update status of one step
                const steps = await storage.pullPendingSteps(workflowId, 1);
                await storage.updateStepStatus(steps[0].id, 'completed');

                // Get all steps
                const allSteps = await storage.getWorkflowSteps(workflowId);
                expect(allSteps).toHaveLength(3);

                // Get only pending steps
                const pendingSteps = await storage.getWorkflowSteps(workflowId, 'pending');
                expect(pendingSteps).toHaveLength(2);
                expect(pendingSteps.every(s => s.status === 'pending')).toBe(true);

                // Get only completed steps
                const completedSteps = await storage.getWorkflowSteps(workflowId, 'completed');
                expect(completedSteps).toHaveLength(1);
                expect(completedSteps[0].status).toBe('completed');
            });

            it('should return steps ordered by created_at', async () => {
                const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', { data: 'test' }, [
                    { name: 'step1', data: { step: 1 } },
                    { name: 'step2', data: { step: 2 } },
                    { name: 'step3', data: { step: 3 } }
                ], undefined);

                const steps = await storage.getWorkflowSteps(workflowId);
                expect(steps).toHaveLength(3);
                expect(steps[0].stepName).toBe('step1');
                expect(steps[1].stepName).toBe('step2');
                expect(steps[2].stepName).toBe('step3');
            });

            it('should return empty array for non-existent workflow', async () => {
                const result = await storage.getWorkflowSteps(randomUUID());
                expect(result).toEqual([]);
            });

            it('should only return steps for the specified workflow', async () => {
                const { workflowId: workflowId1 } = await storage.scheduleWorkflowWithSteps('workflow1', { data: 1 }, [
                    { name: 'step1', data: { data: 1 } },
                    { name: 'step2', data: { data: 2 } }
                ], undefined);
                const { workflowId: workflowId2 } = await storage.scheduleWorkflowWithSteps('workflow2', { data: 2 }, [
                    { name: 'step3', data: { data: 3 } }
                ], undefined);

                const steps1 = await storage.getWorkflowSteps(workflowId1);
                expect(steps1).toHaveLength(2);
                expect(steps1.map(s => s.stepName).sort()).toEqual(['step1', 'step2']);

                const steps2 = await storage.getWorkflowSteps(workflowId2);
                expect(steps2).toHaveLength(1);
                expect(steps2[0].stepName).toBe('step3');
            });
        });

        describe('findWorkflow', () => {
            it('should find workflow by id', async () => {
                const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', { data: 'test' }, [], undefined);

                const result = await storage.findWorkflow(workflowId);

                expect(result).not.toBeNull();
                expect(result?.id).toBe(workflowId);
                expect(result?.name).toBe('test-workflow');
            });

            it('should find workflow by customId', async () => {
                const customId = 'my-custom-id-456';
                const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', { data: 'test' }, [], { customId });

                const result = await storage.findWorkflow(undefined, customId);

                expect(result).not.toBeNull();
                expect(result?.id).toBe(workflowId);
                expect(result?.customId).toBe(customId);
            });

            it('should find workflow by id when both id and customId are provided', async () => {
                const customId = 'my-custom-id-789';
                const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', { data: 'test' }, [], { customId });

                const result = await storage.findWorkflow(workflowId, 'non-existent-custom-id');

                expect(result).not.toBeNull();
                expect(result?.id).toBe(workflowId);
            });

            it('should return null when neither id nor customId is provided', async () => {
                const result = await storage.findWorkflow();
                expect(result).toBeNull();
            });

            it('should return null for non-existent workflow', async () => {
                const result = await storage.findWorkflow(randomUUID());
                expect(result).toBeNull();
            });

            it('should return null for non-existent customId', async () => {
                const result = await storage.findWorkflow(undefined, 'non-existent-custom-id');
                expect(result).toBeNull();
            });
        });

        describe('getWorkflowInstancesByTraceId', () => {
            it('should return workflows with matching traceId', async () => {
                const traceId = randomUUID();
                const { workflowId: workflowId1 } = await storage.scheduleWorkflowWithSteps('workflow1', { data: 1 }, [], { traceId });
                const { workflowId: workflowId2 } = await storage.scheduleWorkflowWithSteps('workflow2', { data: 2 }, [], { traceId });
                const { workflowId: workflowId3 } = await storage.scheduleWorkflowWithSteps('workflow3', { data: 3 }, [], undefined); // No traceId

                const result = await storage.getWorkflowInstancesByTraceId(traceId);

                expect(result).toHaveLength(2);
                const resultIds = result.map(w => w.id).sort();
                expect(resultIds).toEqual([workflowId1, workflowId2].sort());
                expect(result.every(w => w.traceId === traceId)).toBe(true);
            });

            it('should return empty array when no workflows match traceId', async () => {
                const traceId = randomUUID();
                const result = await storage.getWorkflowInstancesByTraceId(traceId);
                expect(result).toEqual([]);
            });

            it('should return all workflows with the same traceId', async () => {
                const traceId1 = randomUUID();
                const traceId2 = randomUUID();

                const { workflowId: workflowId1 } = await storage.scheduleWorkflowWithSteps('workflow1', { data: 1 }, [], { traceId: traceId1 });
                const { workflowId: workflowId2 } = await storage.scheduleWorkflowWithSteps('workflow2', { data: 2 }, [], { traceId: traceId1 });
                const { workflowId: workflowId3 } = await storage.scheduleWorkflowWithSteps('workflow3', { data: 3 }, [], { traceId: traceId2 });

                const result1 = await storage.getWorkflowInstancesByTraceId(traceId1);
                expect(result1).toHaveLength(2);
                expect(result1.map(w => w.id).sort()).toEqual([workflowId1, workflowId2].sort());

                const result2 = await storage.getWorkflowInstancesByTraceId(traceId2);
                expect(result2).toHaveLength(1);
                expect(result2[0].id).toBe(workflowId3);
            });
        });

        describe('lease extension methods', () => {
            it('should extend workflow lease', async () => {
                const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', { data: 'test' }, [], undefined);

                const futureDate = new Date(Date.now() + 5000); // 5 seconds from now
                await storage.extendWorkflowLease(workflowId, futureDate);

                // Method should not throw - specific lease verification depends on implementation
                expect(true).toBe(true);
            });

            it('should extend step lease', async () => {
                const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', { data: 'test' }, [
                    { name: 'step1', data: { step: 1 } }
                ], undefined);

                const steps = await storage.pullPendingSteps(workflowId, 1);
                const stepId = steps[0].id;

                const futureDate = new Date(Date.now() + 5000); // 5 seconds from now
                await storage.extendStepLease(stepId, futureDate);

                // Method should not throw - specific lease verification depends on implementation
                expect(true).toBe(true);
            });

            it('should handle non-existent workflow lease extension gracefully', async () => {
                const futureDate = new Date(Date.now() + 5000);
                await expect(storage.extendWorkflowLease(randomUUID(), futureDate)).resolves.toBeUndefined();
            });

            it('should handle non-existent step lease extension gracefully', async () => {
                const futureDate = new Date(Date.now() + 5000);
                await expect(storage.extendStepLease(randomUUID(), futureDate)).resolves.toBeUndefined();
            });
        });

        describe('lease-based workflow recovery', () => {
            it('should pull workflows with expired leases', async () => {
                // This test verifies that the pull query includes lease expiration logic
                // The exact behavior depends on implementation, but the method should work
                const result = await storage.pullPendingWorkflows(10);
                expect(Array.isArray(result)).toBe(true);
            });

            it('should pull steps with expired leases', async () => {
                const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', { data: 'test' }, [], undefined);

                // This test verifies that the pull query includes lease expiration logic
                const result = await storage.pullPendingSteps(workflowId, 10);
                expect(Array.isArray(result)).toBe(true);
            });
        });

        describe('workflow lifecycle', () => {
            it('should support complete workflow lifecycle', async () => {
                // Schedule workflow
                const { workflowId } = await storage.scheduleWorkflowWithSteps('lifecycle-test', { initial: 'data' }, [
                    { name: 'step1', data: { step: 1 } },
                    { name: 'step2', data: { step: 2 } }
                ], undefined);

                // Verify initial state
                let workflow = await storage.getWorkflowInstance(workflowId);
                expect(workflow?.status).toBe('pending');

                // Pull workflow (changes to running)
                const workflows = await storage.pullPendingWorkflows(1);
                expect(workflows).toHaveLength(1);
                expect(workflows[0].id).toBe(workflowId);

                // Pull and complete steps
                const steps = await storage.pullPendingSteps(workflowId, 10);
                expect(steps).toHaveLength(2);

                await storage.updateStepStatus(steps[0].id, 'completed');
                await storage.updateStepStatus(steps[1].id, 'completed');

                // Update workflow data
                await storage.updateWorkflowData(workflowId, { updated: 'data' });

                // Complete workflow
                await storage.updateWorkflowStatus(workflowId, 'completed');

                // Verify final state
                workflow = await storage.getWorkflowInstance(workflowId);
                expect(workflow?.status).toBe('completed');
                expect(workflow?.data).toEqual({ updated: 'data' });
            });
        });

        describe('Workflow Group Management', () => {
            describe('createWorkflowGroup', () => {
                it('should create a workflow group and return groupId', async () => {
                    const groupId = await storage.createWorkflowGroup('test-group');

                    expect(typeof groupId).toBe('string');
                    expect(groupId.length).toBeGreaterThan(0);
                });

                it('should create a workflow group with waiting workflow', async () => {
                    const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', { data: 'test' }, [], undefined);
                    const groupId = await storage.createWorkflowGroup('test-group', workflowId);

                    const group = await storage.getWorkflowGroup(groupId);
                    expect(group?.waitingWorkflowId).toBe(workflowId);
                });

                it('should allow creating a group without name', async () => {
                    const groupId = await storage.createWorkflowGroup();

                    const group = await storage.getWorkflowGroup(groupId);
                    expect(group?.name).toBeUndefined();
                });
            });

            describe('addWorkflowToGroup', () => {
                it('should add workflow to group', async () => {
                    const groupId = await storage.createWorkflowGroup('test-group');
                    const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', { data: 'test' }, [], undefined);

                    await storage.addWorkflowToGroup(groupId, workflowId);

                    const workflows = await storage.getWorkflowsInGroup(groupId);
                    expect(workflows).toHaveLength(1);
                    expect(workflows[0].id).toBe(workflowId);
                });

                it('should handle non-existent group gracefully', async () => {
                    const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', { data: 'test' }, [], undefined);

                    // Should not throw - implementations should handle gracefully
                    await expect(storage.addWorkflowToGroup(randomUUID(), workflowId)).resolves.toBeUndefined();
                });

                it('should handle non-existent workflow gracefully', async () => {
                    const groupId = await storage.createWorkflowGroup('test-group');

                    // Should not throw - implementations should handle gracefully
                    await expect(storage.addWorkflowToGroup(groupId, randomUUID())).resolves.toBeUndefined();
                });
            });

            describe('updateGroupTaskCount', () => {
                it('should update group task count', async () => {
                    const groupId = await storage.createWorkflowGroup('test-group');

                    for (let i = 0; i <= 4; i++) {
                        const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', { data: 'test' }, [], undefined);
                        await storage.addWorkflowToGroup(groupId, workflowId)
                    }

                    const group = await storage.getWorkflowGroup(groupId);
                    expect(group?.totalTasks).toBe(5);
                });
            });

            describe('incrementGroupCompletedTasks', () => {
                it('should increment completed tasks counter', async () => {
                    const groupId = await storage.createWorkflowGroup('test-group');

                    await storage.incrementGroupCompletedTasks(groupId);

                    const group = await storage.getWorkflowGroup(groupId);
                    expect(group?.completedTasks).toBe(1);

                    await storage.incrementGroupCompletedTasks(groupId);

                    const updatedGroup = await storage.getWorkflowGroup(groupId);
                    expect(updatedGroup?.completedTasks).toBe(2);
                });

                it('should handle non-existent group gracefully', async () => {
                    // Should not throw - implementations should handle gracefully
                    await expect(storage.incrementGroupCompletedTasks(randomUUID())).resolves.toBeUndefined();
                });
            });

            describe('incrementGroupFailedTasks', () => {
                it('should increment failed tasks counter', async () => {
                    const groupId = await storage.createWorkflowGroup('test-group');

                    await storage.incrementGroupFailedTasks(groupId);

                    const group = await storage.getWorkflowGroup(groupId);
                    expect(group?.failedTasks).toBe(1);

                    await storage.incrementGroupFailedTasks(groupId);

                    const updatedGroup = await storage.getWorkflowGroup(groupId);
                    expect(updatedGroup?.failedTasks).toBe(2);
                });

                it('should handle non-existent group gracefully', async () => {
                    // Should not throw - implementations should handle gracefully
                    await expect(storage.incrementGroupFailedTasks(randomUUID())).resolves.toBeUndefined();
                });
            });

            describe('getWorkflowGroup', () => {
                it('should return workflow group for existing group', async () => {
                    const groupId = await storage.createWorkflowGroup('test-group');

                    const group = await storage.getWorkflowGroup(groupId);

                    expect(group).not.toBeNull();
                    expect(group?.id).toBe(groupId);
                    expect(group?.name).toBe('test-group');
                    expect(group?.totalTasks).toBe(0);
                    expect(group?.completedTasks).toBe(0);
                    expect(group?.failedTasks).toBe(0);
                    expect(group?.status).toBe('active');
                });

                it('should return null for non-existent group', async () => {
                    const group = await storage.getWorkflowGroup(randomUUID());
                    expect(group).toBeNull();
                });
            });

            describe('getWorkflowsInGroup', () => {
                it('should return empty array for group with no workflows', async () => {
                    const groupId = await storage.createWorkflowGroup('test-group');

                    const workflows = await storage.getWorkflowsInGroup(groupId);
                    expect(workflows).toEqual([]);
                });

                it('should return workflows in group', async () => {
                    const groupId = await storage.createWorkflowGroup('test-group');
                    const { workflowId: workflowId1 } = await storage.scheduleWorkflowWithSteps('workflow1', { data: 1 }, [], undefined);
                    const { workflowId: workflowId2 } = await storage.scheduleWorkflowWithSteps('workflow2', { data: 2 }, [], undefined);

                    await storage.addWorkflowToGroup(groupId, workflowId1);
                    await storage.addWorkflowToGroup(groupId, workflowId2);

                    const workflows = await storage.getWorkflowsInGroup(groupId);
                    expect(workflows).toHaveLength(2);
                    const workflowIds = workflows.map(w => w.id).sort();
                    expect(workflowIds).toEqual([workflowId1, workflowId2].sort());
                });

                it('should return empty array for non-existent group', async () => {
                    const workflows = await storage.getWorkflowsInGroup(randomUUID());
                    expect(workflows).toEqual([]);
                });
            });

            describe('setGroupWaitingWorkflow', () => {
                it('should set waiting workflow for group', async () => {
                    const groupId = await storage.createWorkflowGroup('test-group');
                    const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', { data: 'test' }, [], undefined);

                    await storage.setGroupWaitingWorkflow(groupId, workflowId);

                    const group = await storage.getWorkflowGroup(groupId);
                    expect(group?.waitingWorkflowId).toBe(workflowId);
                });

                it('should handle non-existent group gracefully', async () => {
                    const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', { data: 'test' }, [], undefined);

                    // Should not throw - implementations should handle gracefully
                    await expect(storage.setGroupWaitingWorkflow(randomUUID(), workflowId)).resolves.toBeUndefined();
                });

                it('should handle non-existent workflow gracefully', async () => {
                    const groupId = await storage.createWorkflowGroup('test-group');

                    // Should not throw - implementations should handle gracefully
                    await expect(storage.setGroupWaitingWorkflow(groupId, randomUUID())).resolves.toBeUndefined();
                });
            });

            describe('getWorkflowGroupsForWorkflow', () => {
                it('should return empty array for workflow not in any groups', async () => {
                    const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', { data: 'test' }, [], undefined);

                    const groups = await storage.getWorkflowGroupsForWorkflow(workflowId);
                    expect(groups).toEqual([]);
                });

                it('should return groups containing the workflow', async () => {
                    const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', { data: 'test' }, [], undefined);
                    const groupId1 = await storage.createWorkflowGroup('group1');
                    const groupId2 = await storage.createWorkflowGroup('group2');

                    await storage.addWorkflowToGroup(groupId1, workflowId);
                    await storage.addWorkflowToGroup(groupId2, workflowId);

                    const groups = await storage.getWorkflowGroupsForWorkflow(workflowId);
                    expect(groups).toHaveLength(2);
                    expect(groups.sort()).toEqual([groupId1, groupId2].sort());
                });

                it('should return only groups containing the specific workflow', async () => {
                    const { workflowId: workflowId1 } = await storage.scheduleWorkflowWithSteps('workflow1', { data: 1 }, [], undefined);
                    const { workflowId: workflowId2 } = await storage.scheduleWorkflowWithSteps('workflow2', { data: 2 }, [], undefined);
                    const groupId1 = await storage.createWorkflowGroup('group1');
                    const groupId2 = await storage.createWorkflowGroup('group2');

                    await storage.addWorkflowToGroup(groupId1, workflowId1);
                    await storage.addWorkflowToGroup(groupId2, workflowId2);

                    const groups1 = await storage.getWorkflowGroupsForWorkflow(workflowId1);
                    expect(groups1).toEqual([groupId1]);

                    const groups2 = await storage.getWorkflowGroupsForWorkflow(workflowId2);
                    expect(groups2).toEqual([groupId2]);
                });

                it('should return empty array for non-existent workflow', async () => {
                    const groups = await storage.getWorkflowGroupsForWorkflow(randomUUID());
                    expect(groups).toEqual([]);
                });
            });

            describe('workflow group lifecycle', () => {
                it('should support complete workflow group lifecycle', async () => {
                    // Create group
                    const groupId = await storage.createWorkflowGroup('lifecycle-group');

                    // Create waiting workflow
                    const { workflowId: waitingWorkflowId } = await storage.scheduleWorkflowWithSteps('waiting-workflow', { data: 'wait' }, [], undefined);
                    await storage.setGroupWaitingWorkflow(groupId, waitingWorkflowId);

                    // Create and add child workflows
                    const { workflowId: workflowId1 } = await storage.scheduleWorkflowWithSteps('child1', { data: 1 }, [], undefined);
                    const { workflowId: workflowId2 } = await storage.scheduleWorkflowWithSteps('child2', { data: 2 }, [], undefined);

                    await storage.addWorkflowToGroup(groupId, workflowId1);
                    await storage.addWorkflowToGroup(groupId, workflowId2);

                    // Verify initial state
                    let group = await storage.getWorkflowGroup(groupId);
                    expect(group?.totalTasks).toBe(2);
                    expect(group?.completedTasks).toBe(0);
                    expect(group?.failedTasks).toBe(0);
                    expect(group?.status).toBe('active');
                    expect(group?.waitingWorkflowId).toBe(waitingWorkflowId);

                    // Complete one workflow
                    await storage.incrementGroupCompletedTasks(groupId);

                    // Fail one workflow
                    await storage.incrementGroupFailedTasks(groupId);

                    // Verify final state
                    group = await storage.getWorkflowGroup(groupId);
                    expect(group?.completedTasks).toBe(1);
                    expect(group?.failedTasks).toBe(1);

                    // Verify workflows in group
                    const workflows = await storage.getWorkflowsInGroup(groupId);
                    expect(workflows).toHaveLength(2);
                });
            });
        });

        describe('updateWorkflowStatusMessage', () => {
            it('should update workflow status message', async () => {
                const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', { data: 'test' }, [], undefined);

                await storage.updateWorkflowStatusMessage(workflowId, 'Processing step 1');

                const workflow = await storage.getWorkflowInstance(workflowId);
                expect(workflow?.statusMessages).toBe('Processing step 1');
                expect(workflow?.statusData).toBeUndefined();
            });

            it('should update workflow status message and data', async () => {
                const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', { data: 'test' }, [], undefined);

                const statusData = { progress: 50, step: 'validation' };
                await storage.updateWorkflowStatusMessage(workflowId, 'Validation in progress', statusData);

                const workflow = await storage.getWorkflowInstance(workflowId);
                expect(workflow?.statusMessages).toBe('Validation in progress');
                expect(workflow?.statusData).toEqual(statusData);
            });

            it('should handle non-existent workflow gracefully', async () => {
                await expect(storage.updateWorkflowStatusMessage(randomUUID(), 'test message')).resolves.toBeUndefined();
            });
        });

        describe('abortRemainingSteps', () => {
            it('should abort all remaining steps for a workflow', async () => {
                const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', { data: 'test' }, [
                    { name: 'step1', data: { step: 1 } },
                    { name: 'step2', data: { step: 2 } },
                    { name: 'step3', data: { step: 3 } }
                ], undefined);

                // Mark one step as completed
                const steps = await storage.pullPendingSteps(workflowId, 1);
                await storage.updateStepStatus(steps[0].id, 'completed');

                // Abort remaining steps
                await storage.abortRemainingSteps(workflowId);

                const allSteps = await storage.getWorkflowSteps(workflowId);
                expect(allSteps).toHaveLength(3);

                const completedSteps = allSteps.filter(s => s.status === 'completed');
                const abortedSteps = allSteps.filter(s => s.status === 'aborted');

                expect(completedSteps).toHaveLength(1);
                expect(abortedSteps).toHaveLength(2);
            });

            it('should abort remaining steps excluding current step', async () => {
                const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', { data: 'test' }, [
                    { name: 'step1', data: { step: 1 } },
                    { name: 'step2', data: { step: 2 } },
                    { name: 'step3', data: { step: 3 } }
                ], undefined);

                // Pull two steps as running
                const runningSteps = await storage.pullPendingSteps(workflowId, 2);
                expect(runningSteps).toHaveLength(2);

                // Abort remaining steps, excluding the first running step
                await storage.abortRemainingSteps(workflowId, runningSteps[0].id);

                const allSteps = await storage.getWorkflowSteps(workflowId);
                expect(allSteps).toHaveLength(3);

                const runningStep = allSteps.find(s => s.id === runningSteps[0].id);
                const otherRunningStep = allSteps.find(s => s.id === runningSteps[1].id);
                const abortedSteps = allSteps.filter(s => s.status === 'aborted');
                const pendingSteps = allSteps.filter(s => s.status === 'pending');

                expect(runningStep?.status).toBe('running'); // Should not be aborted
                expect(otherRunningStep?.status).toBe('aborted'); // Should be aborted
                expect(abortedSteps).toHaveLength(2); // Should have aborted the other running step and the pending step
                expect(pendingSteps).toHaveLength(0); // No steps should remain pending
            });

            it('should handle workflow with no steps', async () => {
                const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', { data: 'test' }, [], undefined);

                // Should not throw
                await expect(storage.abortRemainingSteps(workflowId)).resolves.toBeUndefined();
            });
        });

        describe('updateStepStatusMessage', () => {
            it('should update step status message', async () => {
                const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', { data: 'test' }, [
                    { name: 'step1', data: { step: 1 } }
                ], undefined);

                const steps = await storage.pullPendingSteps(workflowId, 1);
                const stepId = steps[0].id;

                await storage.updateStepStatusMessage(stepId, 'Processing data');

                const updatedSteps = await storage.getWorkflowSteps(workflowId);
                const step = updatedSteps.find(s => s.id === stepId);
                expect(step?.statusMessages).toBe('Processing data');
                expect(step?.statusData).toBeUndefined();
            });

            it('should update step status message and data', async () => {
                const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', { data: 'test' }, [
                    { name: 'step1', data: { step: 1 } }
                ], undefined);

                const steps = await storage.pullPendingSteps(workflowId, 1);
                const stepId = steps[0].id;

                const statusData = { progress: 75, remaining: 25 };
                await storage.updateStepStatusMessage(stepId, 'Almost complete', statusData);

                const updatedSteps = await storage.getWorkflowSteps(workflowId);
                const step = updatedSteps.find(s => s.id === stepId);
                expect(step?.statusMessages).toBe('Almost complete');
                expect(step?.statusData).toEqual(statusData);
            });

            it('should handle non-existent step gracefully', async () => {
                await expect(storage.updateStepStatusMessage(randomUUID(), 'test message')).resolves.toBeUndefined();
            });
        });

        describe('incrementStepRetryCount', () => {
            it('should increment step retry count', async () => {
                const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', { data: 'test' }, [
                    { name: 'step1', data: { step: 1 } }
                ], undefined);

                const steps = await storage.pullPendingSteps(workflowId, 1);
                const stepId = steps[0].id;

                const initialSteps = await storage.getWorkflowSteps(workflowId);
                const initialStep = initialSteps.find(s => s.id === stepId);
                expect(initialStep?.retryCount).toBe(0);

                await storage.incrementStepRetryCount(stepId);

                const updatedSteps = await storage.getWorkflowSteps(workflowId);
                const updatedStep = updatedSteps.find(s => s.id === stepId);
                expect(updatedStep?.retryCount).toBe(1);

                await storage.incrementStepRetryCount(stepId);

                const finalSteps = await storage.getWorkflowSteps(workflowId);
                const finalStep = finalSteps.find(s => s.id === stepId);
                expect(finalStep?.retryCount).toBe(2);
            });

            it('should handle non-existent step gracefully', async () => {
                await expect(storage.incrementStepRetryCount(randomUUID())).resolves.toBeUndefined();
            });
        });

        describe('scheduleStepRetry', () => {
            it('should schedule step retry with future date', async () => {
                const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', { data: 'test' }, [
                    { name: 'step1', data: { step: 1 } }
                ], undefined);

                const steps = await storage.pullPendingSteps(workflowId, 1);
                const stepId = steps[0].id;

                const retryAfter = new Date(Date.now() + 60000); // 1 minute from now
                await storage.scheduleStepRetry(stepId, retryAfter);

                const updatedSteps = await storage.getWorkflowSteps(workflowId);
                const step = updatedSteps.find(s => s.id === stepId);
                expect(step?.status).toBe('pending');
                expect(step?.retryAfter).toEqual(retryAfter);
            });

            it('should handle non-existent step gracefully', async () => {
                const retryAfter = new Date(Date.now() + 60000);
                await expect(storage.scheduleStepRetry(randomUUID(), retryAfter)).resolves.toBeUndefined();
            });
        });

        describe('getStepInstance', () => {
            it('should return step instance for existing step', async () => {
                const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', { data: 'test' }, [
                    { name: 'step1', data: { step: 1 } }
                ], undefined);

                const step = await storage.getStepInstance(workflowId, 'step1');

                expect(step).not.toBeNull();
                expect(step?.workflowId).toBe(workflowId);
                expect(step?.stepName).toBe('step1');
                expect(step?.status).toBe('pending');
                expect(step?.data).toEqual({ step: 1 });
                expect(step?.createdAt).toBeInstanceOf(Date);
                expect(step?.updatedAt).toBeInstanceOf(Date);
            });

            it('should return null for non-existent step name', async () => {
                const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', { data: 'test' }, [], undefined);

                const step = await storage.getStepInstance(workflowId, 'non-existent-step');
                expect(step).toBeNull();
            });

            it('should return null for non-existent workflow', async () => {
                const step = await storage.getStepInstance(randomUUID(), 'step1');
                expect(step).toBeNull();
            });

            it('should return correct step when multiple steps exist', async () => {
                const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', { data: 'test' }, [
                    { name: 'step1', data: { order: 1 } },
                    { name: 'step2', data: { order: 2 } },
                    { name: 'step3', data: { order: 3 } }
                ], undefined);

                const step1 = await storage.getStepInstance(workflowId, 'step1');
                const step2 = await storage.getStepInstance(workflowId, 'step2');
                const step3 = await storage.getStepInstance(workflowId, 'step3');

                expect(step1?.stepName).toBe('step1');
                expect(step1?.data).toEqual({ order: 1 });

                expect(step2?.stepName).toBe('step2');
                expect(step2?.data).toEqual({ order: 2 });

                expect(step3?.stepName).toBe('step3');
                expect(step3?.data).toEqual({ order: 3 });
            });
        });

        describe('listWorkflows', () => {
            it('should return empty result when no workflows exist', async () => {
                const result = await storage.listWorkflows();

                expect(result.workflows).toEqual([]);
                expect(result.total).toBe(0);
            });

            it('should return all workflows when no filters are applied', async () => {
                // Create multiple workflows
                await storage.scheduleWorkflowWithSteps('workflow1', { data: 1 }, [], undefined);
                await storage.scheduleWorkflowWithSteps('workflow2', { data: 2 }, [], undefined);
                await storage.scheduleWorkflowWithSteps('workflow3', { data: 3 }, [], undefined);

                const result = await storage.listWorkflows();

                expect(result.workflows).toHaveLength(3);
                expect(result.total).toBe(3);
                expect(result.workflows.map(w => w.name).sort()).toEqual(['workflow1', 'workflow2', 'workflow3']);
            });

            it('should filter workflows by status', async () => {
                // Create workflows with different statuses
                await storage.scheduleWorkflowWithSteps('workflow1', { data: 1 }, [], undefined);
                const { workflowId: workflowId2 } = await storage.scheduleWorkflowWithSteps('workflow2', { data: 2 }, [], undefined);
                const { workflowId: workflowId3 } = await storage.scheduleWorkflowWithSteps('workflow3', { data: 3 }, [], undefined);

                // Update statuses
                await storage.updateWorkflowStatus(workflowId2, 'running');
                await storage.updateWorkflowStatus(workflowId3, 'completed');

                // Filter by pending status
                const pendingResult = await storage.listWorkflows({ status: 'pending' });
                expect(pendingResult.workflows).toHaveLength(1);
                expect(pendingResult.workflows[0].name).toBe('workflow1');
                expect(pendingResult.total).toBe(1);

                // Filter by running status
                const runningResult = await storage.listWorkflows({ status: 'running' });
                expect(runningResult.workflows).toHaveLength(1);
                expect(runningResult.workflows[0].name).toBe('workflow2');
                expect(runningResult.total).toBe(1);

                // Filter by completed status
                const completedResult = await storage.listWorkflows({ status: 'completed' });
                expect(completedResult.workflows).toHaveLength(1);
                expect(completedResult.workflows[0].name).toBe('workflow3');
                expect(completedResult.total).toBe(1);
            });

            it('should filter workflows by exact name match', async () => {
                // Create workflows with different names
                await storage.scheduleWorkflowWithSteps('document-processing-workflow', { data: 1 }, [], undefined);
                await storage.scheduleWorkflowWithSteps('matching-workflow', { data: 2 }, [], undefined);
                await storage.scheduleWorkflowWithSteps('document-processing-workflow', { data: 3 }, [], undefined); // Same name as first

                // Filter by exact name
                const result = await storage.listWorkflows({ name: 'document-processing-workflow' });

                expect(result.workflows).toHaveLength(2);
                expect(result.total).toBe(2);
                expect(result.workflows.every(w => w.name === 'document-processing-workflow')).toBe(true);
            });

            it('should filter workflows by traceId', async () => {
                const traceIdA = '550e8400-e29b-41d4-a716-446655440000';
                const traceIdB = '550e8400-e29b-41d4-a716-446655440001';

                await storage.scheduleWorkflowWithSteps('workflow1', { data: 1 }, [], { traceId: traceIdA });
                await storage.scheduleWorkflowWithSteps('workflow2', { data: 2 }, [], { traceId: traceIdB });
                await storage.scheduleWorkflowWithSteps('workflow3', { data: 3 }, [], { traceId: traceIdA });

                const result = await storage.listWorkflows({ traceId: traceIdA });

                expect(result.workflows).toHaveLength(2);
                expect(result.total).toBe(2);
                expect(result.workflows.every(w => w.traceId === traceIdA)).toBe(true);
                expect(result.workflows.map(w => w.name).sort()).toEqual(['workflow1', 'workflow3']);
            });

            it('should return empty result when filtering by unknown traceId', async () => {
                await storage.scheduleWorkflowWithSteps('workflow1', { data: 1 }, [], {
                    traceId: '550e8400-e29b-41d4-a716-446655440000',
                });

                const result = await storage.listWorkflows({ traceId: '550e8400-e29b-41d4-a716-446655440099' });

                expect(result.workflows).toEqual([]);
                expect(result.total).toBe(0);
            });

            it('should filter workflows by date ranges', async () => {
                const now = new Date();
                const oneHourAgo = new Date(now.getTime() - 60 * 60 * 1000);
                const oneHourFromNow = new Date(now.getTime() + 60 * 60 * 1000);

                // Create workflows at different times (simulate by creating and then checking)
                await storage.scheduleWorkflowWithSteps('workflow1', { data: 1 }, [], undefined);
                await storage.scheduleWorkflowWithSteps('workflow2', { data: 2 }, [], undefined);

                // Get all workflows to check their creation times
                const allWorkflows = await storage.listWorkflows();
                expect(allWorkflows.workflows.length).toBeGreaterThanOrEqual(2);

                // Filter by createdAfter
                const recentResult = await storage.listWorkflows({ createdAfter: oneHourAgo });
                expect(recentResult.total).toBe(allWorkflows.total);

                // Filter by createdBefore (future date should include all)
                const futureResult = await storage.listWorkflows({ createdBefore: oneHourFromNow });
                expect(futureResult.total).toBe(allWorkflows.total);
            });

            it('should combine multiple filters', async () => {
                // Create workflows with different combinations
                await storage.scheduleWorkflowWithSteps('workflow1', { data: 1 }, [], undefined);
                const { workflowId: workflowId2 } = await storage.scheduleWorkflowWithSteps('workflow2', { data: 2 }, [], undefined);
                await storage.scheduleWorkflowWithSteps('workflow1', { data: 3 }, [], undefined); // Same name, different data

                // Update one to running status
                await storage.updateWorkflowStatus(workflowId2, 'running');

                // Filter by name AND status
                const result = await storage.listWorkflows({ name: 'workflow1', status: 'pending' });

                expect(result.workflows).toHaveLength(2);
                expect(result.total).toBe(2);
                expect(result.workflows.every(w => w.name === 'workflow1' && w.status === 'pending')).toBe(true);
            });

            it('should respect limit parameter', async () => {
                // Create multiple workflows
                for (let i = 0; i < 5; i++) {
                    await storage.scheduleWorkflowWithSteps(`workflow${i}`, { data: i }, [], undefined);
                }

                const result = await storage.listWorkflows({ limit: 3 });

                expect(result.workflows).toHaveLength(3);
                expect(result.total).toBe(5);
            });

            it('should respect offset parameter', async () => {
                // Create multiple workflows
                for (let i = 0; i < 5; i++) {
                    await storage.scheduleWorkflowWithSteps(`workflow${i}`, { data: i }, [], undefined);
                    await sleep(10); // Ensure different created_at timestamps
                }

                const result = await storage.listWorkflows({ limit: 2, offset: 2 });
                expect(result.workflows).toHaveLength(2);
                expect(result.total).toBe(5);
                // Should get workflows 2 and 3 (0-indexed offset, ordered by created_at DESC)
                expect(result.workflows[0].name).toBe('workflow2');
                expect(result.workflows[1].name).toBe('workflow1');
            });

            it('should return workflows ordered by created_at descending', async () => {
                // Create workflows with a small delay to ensure different timestamps
                await storage.scheduleWorkflowWithSteps('workflow1', { data: 1 }, [], undefined);
                await new Promise(resolve => setTimeout(resolve, 10));
                await storage.scheduleWorkflowWithSteps('workflow2', { data: 2 }, [], undefined);
                await new Promise(resolve => setTimeout(resolve, 10));
                await storage.scheduleWorkflowWithSteps('workflow3', { data: 3 }, [], undefined);

                const result = await storage.listWorkflows();

                expect(result.workflows).toHaveLength(3);
                // Should be ordered by created_at descending (newest first)
                expect(result.workflows[0].name).toBe('workflow3');
                expect(result.workflows[1].name).toBe('workflow2');
                expect(result.workflows[2].name).toBe('workflow1');
            });

            it('should handle pagination correctly', async () => {
                // Create 10 workflows
                for (let i = 0; i < 10; i++) {
                    await storage.scheduleWorkflowWithSteps(`workflow${i}`, { data: i }, [], undefined);
                }

                // Get first page
                const page1 = await storage.listWorkflows({ limit: 3, offset: 0 });
                expect(page1.workflows).toHaveLength(3);
                expect(page1.total).toBe(10);

                // Get second page
                const page2 = await storage.listWorkflows({ limit: 3, offset: 3 });
                expect(page2.workflows).toHaveLength(3);
                expect(page2.total).toBe(10);

                // Get third page
                const page3 = await storage.listWorkflows({ limit: 3, offset: 6 });
                expect(page3.workflows).toHaveLength(3);
                expect(page3.total).toBe(10);

                // Get last page
                const page4 = await storage.listWorkflows({ limit: 3, offset: 9 });
                expect(page4.workflows).toHaveLength(1);
                expect(page4.total).toBe(10);
            });

            it('should return correct workflow data structure', async () => {
                const customId = 'test-custom-id';
                const traceId = '550e8400-e29b-41d4-a716-446655440000'; // Valid UUID
                const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', { test: 'data' }, [], {
                    customId,
                    traceId
                });

                const result = await storage.listWorkflows({ name: 'test-workflow' });

                expect(result.workflows).toHaveLength(1);
                const workflow = result.workflows[0];

                expect(workflow.id).toBe(workflowId);
                expect(workflow.name).toBe('test-workflow');
                expect(workflow.status).toBe('pending');
                expect(workflow.data).toEqual({ test: 'data' });
                expect(workflow.customId).toBe(customId);
                expect(workflow.traceId).toBe(traceId);
                expect(workflow.createdAt).toBeInstanceOf(Date);
                expect(workflow.updatedAt).toBeInstanceOf(Date);
                expect(workflow.startedAt).toBeUndefined();
                expect(workflow.finishedAt).toBeUndefined();
            });

            it('should handle empty filter options gracefully', async () => {
                await storage.scheduleWorkflowWithSteps('test-workflow', { data: 'test' }, [], undefined);

                const result = await storage.listWorkflows({});

                expect(result.workflows).toHaveLength(1);
                expect(result.total).toBe(1);
            });

            it('should handle undefined filter options gracefully', async () => {
                await storage.scheduleWorkflowWithSteps('test-workflow', { data: 'test' }, [], undefined);

                const result = await storage.listWorkflows(undefined);

                expect(result.workflows).toHaveLength(1);
                expect(result.total).toBe(1);
            });

            it('should sort by created_at ascending when sortBy and sortOrder are provided', async () => {
                await storage.scheduleWorkflowWithSteps('workflow1', { data: 1 }, [], undefined);
                await sleep(10);
                await storage.scheduleWorkflowWithSteps('workflow2', { data: 2 }, [], undefined);
                await sleep(10);
                await storage.scheduleWorkflowWithSteps('workflow3', { data: 3 }, [], undefined);

                const result = await storage.listWorkflows({ sortBy: 'created_at', sortOrder: 'asc' });

                expect(result.workflows.map(w => w.name)).toEqual(['workflow1', 'workflow2', 'workflow3']);
            });

            it('should sort by updated_at', async () => {
                await storage.scheduleWorkflowWithSteps('workflow1', { data: 1 }, [], undefined);
                const { workflowId: id2 } = await storage.scheduleWorkflowWithSteps('workflow2', { data: 2 }, [], undefined);
                const { workflowId: id3 } = await storage.scheduleWorkflowWithSteps('workflow3', { data: 3 }, [], undefined);

                await sleep(10);
                await storage.updateWorkflowData(id3, { data: 'updated3' });
                await sleep(10);
                await storage.updateWorkflowData(id2, { data: 'updated2' });

                const result = await storage.listWorkflows({ sortBy: 'updated_at', sortOrder: 'asc' });

                // workflow1 never updated (earliest), then workflow3, then workflow2 (most recent)
                expect(result.workflows.map(w => w.name)).toEqual(['workflow1', 'workflow3', 'workflow2']);
            });

            it('should sort by started_at with nulls last', async () => {
                const { workflowId: id1 } = await storage.scheduleWorkflowWithSteps('workflow1', { data: 1 }, [], undefined);
                const { workflowId: id2 } = await storage.scheduleWorkflowWithSteps('workflow2', { data: 2 }, [], undefined);
                await storage.scheduleWorkflowWithSteps('workflow3', { data: 3 }, [], undefined);

                await sleep(10);
                await storage.updateWorkflowStatus(id1, 'running');
                await sleep(10);
                await storage.updateWorkflowStatus(id2, 'running');

                const result = await storage.listWorkflows({ sortBy: 'started_at', sortOrder: 'desc' });

                // workflow2 started most recently, workflow3 has no started_at so sorts last
                expect(result.workflows.map(w => w.name)).toEqual(['workflow2', 'workflow1', 'workflow3']);
            });

            it('should sort by finished_at with nulls last', async () => {
                const { workflowId: id1 } = await storage.scheduleWorkflowWithSteps('workflow1', { data: 1 }, [], undefined);
                const { workflowId: id2 } = await storage.scheduleWorkflowWithSteps('workflow2', { data: 2 }, [], undefined);
                await storage.scheduleWorkflowWithSteps('workflow3', { data: 3 }, [], undefined);

                await sleep(10);
                await storage.updateWorkflowStatus(id1, 'completed');
                await sleep(10);
                await storage.updateWorkflowStatus(id2, 'completed');

                const result = await storage.listWorkflows({ sortBy: 'finished_at', sortOrder: 'desc' });

                expect(result.workflows.map(w => w.name)).toEqual(['workflow2', 'workflow1', 'workflow3']);
            });

            it('should filter by a selectable date field', async () => {
                await storage.scheduleWorkflowWithSteps('workflow1', { data: 1 }, [], undefined);
                const { workflowId: id2 } = await storage.scheduleWorkflowWithSteps('workflow2', { data: 2 }, [], undefined);

                const all = await storage.listWorkflows();
                const wf1 = all.workflows.find(w => w.name === 'workflow1')!;

                await sleep(10);
                await storage.updateWorkflowData(id2, { data: 'updated2' });

                const cutoff = new Date(wf1.updatedAt.getTime() + 5);
                const result = await storage.listWorkflows({ dateField: 'updated_at', dateTo: cutoff });

                // Only workflow1's updated_at (its creation time) is <= the cutoff
                expect(result.workflows.map(w => w.name)).toEqual(['workflow1']);
            });

            it('should filter workflows by priority', async () => {
                await storage.scheduleWorkflowWithSteps('workflow1', { data: 1 }, [], { priority: 10 });
                await storage.scheduleWorkflowWithSteps('workflow2', { data: 2 }, [], { priority: 5 });
                await storage.scheduleWorkflowWithSteps('workflow3', { data: 3 }, [], { priority: 10 });

                const highResult = await storage.listWorkflows({ priority: 10 });
                expect(highResult.total).toBe(2);
                expect(highResult.workflows.every(w => w.priority === 10)).toBe(true);

                const lowResult = await storage.listWorkflows({ priority: 0 });
                expect(lowResult.total).toBe(0);
            });
        });

        describe('getPendingWorkflowPriorityCounts', () => {
            it('should return empty array when no pending workflows in range', async () => {
                const now = new Date();
                const from = new Date(now.getTime() - 60 * 60 * 1000);
                const to = new Date(now.getTime() + 60 * 60 * 1000);

                const result = await storage.getPendingWorkflowPriorityCounts(from, to);

                expect(result).toEqual([]);
            });

            it('should count only pending workflows grouped by priority, sorted by name and priority desc', async () => {
                const now = new Date();
                const from = new Date(now.getTime() - 60 * 60 * 1000);
                const to = new Date(now.getTime() + 60 * 60 * 1000);

                await storage.scheduleWorkflowWithSteps('wf-high-1', { data: 1 }, [], { priority: 10 });
                await storage.scheduleWorkflowWithSteps('wf-high-2', { data: 2 }, [], { priority: 10 });
                await storage.scheduleWorkflowWithSteps('wf-normal', { data: 3 }, [], { priority: 5 });
                await storage.scheduleWorkflowWithSteps('wf-low', { data: 4 }, [], { priority: 0 });
                const { workflowId: runningId } = await storage.scheduleWorkflowWithSteps('wf-running', { data: 5 }, [], { priority: 10 });
                await storage.updateWorkflowStatus(runningId, 'running');

                const result = await storage.getPendingWorkflowPriorityCounts(from, to);

                expect(result).toEqual([
                    { name: 'wf-high-1', priority: 10, count: 1 },
                    { name: 'wf-high-2', priority: 10, count: 1 },
                    { name: 'wf-low', priority: 0, count: 1 },
                    { name: 'wf-normal', priority: 5, count: 1 }
                ]);
            });

            it('should return empty array when date range excludes all workflows', async () => {
                await storage.scheduleWorkflowWithSteps('wf-pending', { data: 1 }, [], { priority: 5 });

                const pastFrom = new Date(Date.now() - 2 * 60 * 60 * 1000);
                const pastTo = new Date(Date.now() - 60 * 60 * 1000);

                const result = await storage.getPendingWorkflowPriorityCounts(pastFrom, pastTo);

                expect(result).toEqual([]);
            });
        });

        describe('Data Cleanup Methods', () => {
            describe('deleteCompletedWorkflowsOlderThan', () => {
                it('should delete completed workflows older than specified date', async () => {
                    const oldDate = new Date(Date.now() - 1000 * 60 * 60 * 24 * 60); // 60 days ago
                    const recentDate = new Date(Date.now() - 1000 * 60 * 60 * 24 * 10); // 10 days ago

                    // Create old completed workflow
                    const { workflowId: oldWorkflowId } = await storage.scheduleWorkflowWithSteps('old-workflow', { data: 'old' }, [], undefined);
                    await storage.updateWorkflowStatus(oldWorkflowId, 'completed');
                    // For PostgreSQL, we need to update the finished_at in the database
                    // For mock, we can set it on the returned object
                    if (storage.constructor.name === 'PsqlWorkflowStorage') {
                        // Update finished_at directly in database for PostgreSQL
                        await (storage as any).executeQuery(
                            'UPDATE workflow_instances SET finished_at = $1 WHERE id = $2',
                            [oldDate, oldWorkflowId]
                        );
                    } else {
                        // For mock, set it on the returned object
                        const oldWorkflow = await storage.getWorkflowInstance(oldWorkflowId);
                        if (oldWorkflow) {
                            oldWorkflow.finishedAt = oldDate;
                        }
                    }

                    // Create recent completed workflow
                    const { workflowId: recentWorkflowId } = await storage.scheduleWorkflowWithSteps('recent-workflow', { data: 'recent' }, [], undefined);
                    await storage.updateWorkflowStatus(recentWorkflowId, 'completed');
                    if (storage.constructor.name === 'PsqlWorkflowStorage') {
                        // Update finished_at directly in database for PostgreSQL
                        await (storage as any).executeQuery(
                            'UPDATE workflow_instances SET finished_at = $1 WHERE id = $2',
                            [recentDate, recentWorkflowId]
                        );
                    } else {
                        // For mock, set it on the returned object
                        const recentWorkflow = await storage.getWorkflowInstance(recentWorkflowId);
                        if (recentWorkflow) {
                            recentWorkflow.finishedAt = recentDate;
                        }
                    }

                    // Create pending workflow (should not be deleted)
                    const { workflowId: pendingWorkflowId } = await storage.scheduleWorkflowWithSteps('pending-workflow', { data: 'pending' }, [], undefined);

                    const cutoff = new Date(Date.now() - 1000 * 60 * 60 * 24 * 30); // 30 days ago
                    const result = await storage.deleteCompletedWorkflowsOlderThan(cutoff, 1000);

                    expect(result.deletedCount).toBe(1);

                    // Verify old workflow is deleted
                    const deletedWorkflow = await storage.getWorkflowInstance(oldWorkflowId);
                    expect(deletedWorkflow).toBeNull();

                    // Verify recent and pending workflows still exist
                    const remainingRecent = await storage.getWorkflowInstance(recentWorkflowId);
                    expect(remainingRecent).not.toBeNull();

                    const remainingPending = await storage.getWorkflowInstance(pendingWorkflowId);
                    expect(remainingPending).not.toBeNull();
                });

                it('should respect the limit parameter', async () => {
                    const oldDate = new Date(Date.now() - 1000 * 60 * 60 * 24 * 60); // 60 days ago

                    // Create multiple old completed workflows
                    for (let i = 0; i < 5; i++) {
                        const { workflowId } = await storage.scheduleWorkflowWithSteps(`old-workflow-${i}`, { data: `old-${i}` }, [], undefined);
                        await storage.updateWorkflowStatus(workflowId, 'completed');
                        // For PostgreSQL, we need to update the finished_at in the database
                        // For mock, we can set it on the returned object
                        if (storage.constructor.name === 'PsqlWorkflowStorage') {
                            // Update finished_at directly in database for PostgreSQL
                            await (storage as any).executeQuery(
                                'UPDATE workflow_instances SET finished_at = $1 WHERE id = $2',
                                [oldDate, workflowId]
                            );
                        } else {
                            // For mock, set it on the returned object
                            const workflow = await storage.getWorkflowInstance(workflowId);
                            if (workflow) {
                                workflow.finishedAt = oldDate;
                            }
                        }
                    }

                    const cutoff = new Date(Date.now() - 1000 * 60 * 60 * 24 * 30); // 30 days ago
                    const result = await storage.deleteCompletedWorkflowsOlderThan(cutoff, 2);

                    expect(result.deletedCount).toBe(2);
                });
            });

            describe('deleteOrphanedWorkflowGroupsOlderThan', () => {
                it('should delete orphaned workflow groups older than specified date', async () => {
                    const oldDate = new Date(Date.now() - 1000 * 60 * 60 * 24 * 60); // 60 days ago
                    const recentDate = new Date(Date.now() - 1000 * 60 * 60 * 24 * 10); // 10 days ago

                    // Create orphaned old group (no members)
                    const oldGroupId = await storage.createWorkflowGroup('old-group');
                    // For PostgreSQL, we need to update the updated_at in the database
                    if (storage.constructor.name === 'PsqlWorkflowStorage') {
                        await (storage as any).executeQuery(
                            'UPDATE workflow_groups SET updated_at = $1 WHERE id = $2',
                            [oldDate, oldGroupId]
                        );
                    } else {
                        // For mock, set it on the returned object
                        const oldGroup = await storage.getWorkflowGroup(oldGroupId);
                        if (oldGroup) {
                            oldGroup.updatedAt = oldDate;
                        }
                    }

                    // Create orphaned recent group
                    const recentGroupId = await storage.createWorkflowGroup('recent-group');
                    if (storage.constructor.name === 'PsqlWorkflowStorage') {
                        await (storage as any).executeQuery(
                            'UPDATE workflow_groups SET updated_at = $1 WHERE id = $2',
                            [recentDate, recentGroupId]
                        );
                    } else {
                        const recentGroup = await storage.getWorkflowGroup(recentGroupId);
                        if (recentGroup) {
                            recentGroup.updatedAt = recentDate;
                        }
                    }

                    // Create group with members (should not be deleted)
                    const memberGroupId = await storage.createWorkflowGroup('member-group');
                    const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', { data: 'test' }, [], undefined);
                    await storage.addWorkflowToGroup(memberGroupId, workflowId);
                    if (storage.constructor.name === 'PsqlWorkflowStorage') {
                        await (storage as any).executeQuery(
                            'UPDATE workflow_groups SET updated_at = $1 WHERE id = $2',
                            [oldDate, memberGroupId]
                        );
                    } else {
                        const memberGroup = await storage.getWorkflowGroup(memberGroupId);
                        if (memberGroup) {
                            memberGroup.updatedAt = oldDate;
                        }
                    }

                    const cutoff = new Date(Date.now() - 1000 * 60 * 60 * 24 * 30); // 30 days ago
                    const result = await storage.deleteOrphanedWorkflowGroupsOlderThan(cutoff, 100);

                    expect(result.deletedCount).toBe(1);

                    // Verify old orphaned group is deleted
                    const deletedGroup = await storage.getWorkflowGroup(oldGroupId);
                    expect(deletedGroup).toBeNull();

                    // Verify recent orphaned group still exists
                    const remainingRecent = await storage.getWorkflowGroup(recentGroupId);
                    expect(remainingRecent).not.toBeNull();

                    // Verify group with members still exists
                    const remainingMember = await storage.getWorkflowGroup(memberGroupId);
                    expect(remainingMember).not.toBeNull();
                });
            });

            describe('deleteCompletedWorkflowGroupsOlderThan', () => {
                it('should delete completed workflow groups older than specified date', async () => {
                    const oldDate = new Date(Date.now() - 1000 * 60 * 60 * 24 * 60); // 60 days ago
                    const recentDate = new Date(Date.now() - 1000 * 60 * 60 * 24 * 10); // 10 days ago

                    // Create old completed group
                    const oldGroupId = await storage.createWorkflowGroup('old-completed-group');
                    // For PostgreSQL, we need to update the status and updated_at in the database
                    if (storage.constructor.name === 'PsqlWorkflowStorage') {
                        await (storage as any).executeQuery(
                            'UPDATE workflow_groups SET status = $1, updated_at = $2 WHERE id = $3',
                            ['completed', oldDate, oldGroupId]
                        );
                    } else {
                        // For mock, set it on the returned object
                        const oldGroup = await storage.getWorkflowGroup(oldGroupId);
                        if (oldGroup) {
                            oldGroup.status = 'completed';
                            oldGroup.updatedAt = oldDate;
                        }
                    }

                    // Create recent completed group
                    const recentGroupId = await storage.createWorkflowGroup('recent-completed-group');
                    if (storage.constructor.name === 'PsqlWorkflowStorage') {
                        await (storage as any).executeQuery(
                            'UPDATE workflow_groups SET status = $1, updated_at = $2 WHERE id = $3',
                            ['completed', recentDate, recentGroupId]
                        );
                    } else {
                        const recentGroup = await storage.getWorkflowGroup(recentGroupId);
                        if (recentGroup) {
                            recentGroup.status = 'completed';
                            recentGroup.updatedAt = recentDate;
                        }
                    }

                    // Create active group (should not be deleted)
                    const activeGroupId = await storage.createWorkflowGroup('active-group');
                    if (storage.constructor.name === 'PsqlWorkflowStorage') {
                        await (storage as any).executeQuery(
                            'UPDATE workflow_groups SET updated_at = $1 WHERE id = $2',
                            [oldDate, activeGroupId]
                        );
                    } else {
                        const activeGroup = await storage.getWorkflowGroup(activeGroupId);
                        if (activeGroup) {
                            activeGroup.updatedAt = oldDate;
                        }
                    }

                    const cutoff = new Date(Date.now() - 1000 * 60 * 60 * 24 * 30); // 30 days ago
                    const result = await storage.deleteCompletedWorkflowGroupsOlderThan(cutoff, 100);

                    expect(result.deletedCount).toBe(1);

                    // Verify old completed group is deleted
                    const deletedGroup = await storage.getWorkflowGroup(oldGroupId);
                    expect(deletedGroup).toBeNull();

                    // Verify recent completed group still exists
                    const remainingRecent = await storage.getWorkflowGroup(recentGroupId);
                    expect(remainingRecent).not.toBeNull();

                    // Verify active group still exists
                    const remainingActive = await storage.getWorkflowGroup(activeGroupId);
                    expect(remainingActive).not.toBeNull();
                });
            });
        });

        describe('pending purge', () => {
            it('counts only pending runs, and filters by name and age', async () => {
                const a = await storage.scheduleWorkflowWithSteps('purge:charge', { a: 1 }, []);
                const b = await storage.scheduleWorkflowWithSteps('purge:charge', { a: 2 }, []);
                const c = await storage.scheduleWorkflowWithSteps('purge:report', { a: 3 }, []);
                await storage.updateWorkflowStatus(b.workflowId, 'running');
                await storage.updateWorkflowStatus(c.workflowId, 'completed');

                expect(await storage.countPendingWorkflows()).toBe(1);
                expect(await storage.countPendingWorkflows({ name: 'purge:charge' })).toBe(1);
                expect(await storage.countPendingWorkflows({ name: 'purge:report' })).toBe(0);
                // future cutoff: everything created so far is older
                expect(await storage.countPendingWorkflows({ olderThan: new Date(Date.now() + 60_000) })).toBe(1);
                // past cutoff: nothing is older
                expect(await storage.countPendingWorkflows({ olderThan: new Date(Date.now() - 60_000) })).toBe(0);
                expect(await storage.countPendingWorkflows({ name: 'purge:charge', olderThan: new Date(Date.now() - 60_000) })).toBe(0);
                expect(a.workflowId).not.toBe(b.workflowId);
            });

            it('purges only pending runs, cascading their steps', async () => {
                const pending = await storage.scheduleWorkflowWithSteps('purge:job', { a: 1 }, [
                    { name: 'step-a', data: { a: 1 } },
                ]);
                const running = await storage.scheduleWorkflowWithSteps('purge:job', { a: 2 }, [
                    { name: 'step-b', data: { a: 2 } },
                ]);
                await storage.updateWorkflowStatus(running.workflowId, 'running');

                const result = await storage.purgePendingWorkflows({ name: 'purge:job' });

                expect(result.deletedCount).toBe(1);
                expect(await storage.getWorkflowInstance(pending.workflowId)).toBeNull();
                expect(await storage.getWorkflowSteps(pending.workflowId)).toEqual([]);
                expect(await storage.getWorkflowInstance(running.workflowId)).not.toBeNull();
                expect((await storage.getWorkflowSteps(running.workflowId)).map(s => s.stepName)).toEqual(['step-b']);
            });

            it('respects the limit and does nothing when nothing is pending', async () => {
                expect(await storage.purgePendingWorkflows()).toEqual({ deletedCount: 0 });

                for (let i = 0; i < 5; i++) {
                    await storage.scheduleWorkflowWithSteps('purge:bulk', { i }, []);
                }
                const first = await storage.purgePendingWorkflows({ limit: 2 });
                expect(first.deletedCount).toBe(2);
                expect(await storage.countPendingWorkflows()).toBe(3);

                const rest = await storage.purgePendingWorkflows({ name: 'purge:bulk' });
                expect(rest.deletedCount).toBe(3);
                expect(await storage.countPendingWorkflows()).toBe(0);
            });
        });
    });
}

// Test runner for MockWorkflowStorage
import { MockWorkflowStorage } from './mock/mock';
import { sleep } from './test-helpers';

describe('MockWorkflowStorage Implementation', () => {
    createWorkflowStorageTests(() => new MockWorkflowStorage());
});

// PostgreSQL tests are in a separate file: psql/storage.test.ts
// This allows running PostgreSQL tests independently when the database is available
