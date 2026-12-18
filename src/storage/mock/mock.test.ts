import { describe, it, expect, beforeEach } from 'vitest';
import { MockWorkflowStorage } from './mock';

describe('MockWorkflowStorage', () => {
    let storage: MockWorkflowStorage;

    beforeEach(() => {
        storage = new MockWorkflowStorage();
    });

    describe('scheduleWorkflowWithSteps', () => {
        it('should create a workflow with correct properties', async () => {
            const result = await storage.scheduleWorkflowWithSteps('test-workflow', { foo: 'data' }, []);

            expect(result).toHaveProperty('workflowId');
            expect(result.workflowId).toMatch(/^wf-\d+$/);

            const workflows = storage.getWorkflows();
            expect(workflows).toHaveLength(1);
            expect(workflows[0]).toEqual({
                id: result.workflowId,
                name: 'test-workflow',
                status: 'pending',
                data: { foo: 'data' },
                initialData: { foo: 'data' },
                retryCount: 0,
                retryDelayMs: 1000,
                priority: 5,
                createdAt: expect.any(Date),
                updatedAt: expect.any(Date)
            });
        });

        it('should generate unique IDs for multiple workflows', async () => {
            const result1 = await storage.scheduleWorkflowWithSteps('workflow1', { foo: 'data1' }, []);
            const result2 = await storage.scheduleWorkflowWithSteps('workflow2', { foo: 'data2' }, []);

            expect(result1.workflowId).not.toBe(result2.workflowId);
            expect(storage.getWorkflows()).toHaveLength(2);
        });
    });

    describe('pullPendingWorkflows', () => {
        it('should return empty array when no pending workflows', async () => {
            const result = await storage.pullPendingWorkflows(10);
            expect(result).toEqual([]);
        });

        it('should pull pending workflows and change status to running', async () => {
            await storage.scheduleWorkflowWithSteps('workflow1', { foo: 'data1' }, []);
            await storage.scheduleWorkflowWithSteps('workflow2', { foo: 'data2' }, []);

            const pending = await storage.pullPendingWorkflows(10);
            expect(pending).toHaveLength(2);
            expect(pending[0].status).toBe('running');
            expect(pending[1].status).toBe('running');

            // Verify internal state changed
            const workflows = storage.getWorkflows();
            expect(workflows[0].status).toBe('running');
            expect(workflows[1].status).toBe('running');
        });

        it('should respect the limit parameter', async () => {
            await storage.scheduleWorkflowWithSteps('workflow1', { foo: 'data1' }, []);
            await storage.scheduleWorkflowWithSteps('workflow2', { foo: 'data2' }, []);
            await storage.scheduleWorkflowWithSteps('workflow3', { foo: 'data3' }, []);

            const pending = await storage.pullPendingWorkflows(2);
            expect(pending).toHaveLength(2);

            // Only first 2 should be running
            const workflows = storage.getWorkflows();
            expect(workflows.filter(w => w.status === 'running')).toHaveLength(2);
            expect(workflows.filter(w => w.status === 'pending')).toHaveLength(1);
        });

        it('should not pull already running workflows', async () => {
            await storage.scheduleWorkflowWithSteps('workflow1', { foo: 'data1' }, []);
            await storage.scheduleWorkflowWithSteps('workflow2', { foo: 'data2' }, []);

            // Pull first batch
            await storage.pullPendingWorkflows(1);

            // Pull second batch - should only get remaining pending
            const secondBatch = await storage.pullPendingWorkflows(10);
            expect(secondBatch).toHaveLength(1);
        });
    });

    describe('updateWorkflowStatus', () => {
        it('should update workflow status and timestamp', async () => {
            const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', { foo: 'data' }, []);
            const originalWorkflow = storage.getWorkflows()[0];
            const originalUpdatedAt = originalWorkflow.updatedAt;

            await storage.updateWorkflowStatus(workflowId, 'completed');

            const updatedWorkflow = storage.getWorkflows()[0];
            expect(updatedWorkflow.status).toBe('completed');
            expect(updatedWorkflow.updatedAt).toBeInstanceOf(Date);
            expect(updatedWorkflow.updatedAt.getTime()).toBeGreaterThanOrEqual(originalUpdatedAt.getTime());
        });

        it('should not throw error for non-existent workflow', async () => {
            // Should not throw - mock implementation just ignores
            await expect(storage.updateWorkflowStatus('non-existent', 'completed')).resolves.toBeUndefined();
        });
    });

    describe('updateWorkflowData', () => {
        it('should update workflow data and timestamp', async () => {
            const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', { foo: 'data' }, []);
            const originalWorkflow = storage.getWorkflows()[0];
            const originalUpdatedAt = originalWorkflow.updatedAt;

            await storage.updateWorkflowData(workflowId, { foo: 'new' });

            const updatedWorkflow = storage.getWorkflows()[0];
            expect(updatedWorkflow.data).toEqual({ foo: 'new' });
            expect(updatedWorkflow.updatedAt).toBeInstanceOf(Date);
            expect(updatedWorkflow.updatedAt.getTime()).toBeGreaterThanOrEqual(originalUpdatedAt.getTime());
        });

        it('should keep initialData immutable when workflow data is updated', async () => {
            const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', { foo: 'data', nested: { a: 1 } }, []);

            await storage.updateWorkflowData(workflowId, { foo: 'merged', other: true });

            const updatedWorkflow = storage.getWorkflows()[0];
            expect(updatedWorkflow.data).toEqual({ foo: 'merged', other: true });
            expect(updatedWorkflow.initialData).toEqual({ foo: 'data', nested: { a: 1 } });
        });

        it('should not throw error for non-existent workflow', async () => {
            await expect(storage.updateWorkflowData('non-existent', { foo: 'new' })).resolves.toBeUndefined();
        });
    });

    it('should create step instances with correct properties', async () => {
        const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', { data: '1' }, [
            { name: 'step1', data: { foo: '1' } },
            { name: 'step2', data: { foo: '2' } }
        ])
        const createdSteps = storage.getSteps();
        expect(createdSteps).toHaveLength(2);

        expect(createdSteps[0]).toEqual({
            id: expect.stringMatching(/^step-\d+$/),
            workflowId,
            stepName: 'step1',
            status: 'pending',
            data: { foo: '1' },
            retryCount: 0,
            retryDelayMs: 1000,
            orderIndex: 0,
            createdAt: expect.any(Date),
            updatedAt: expect.any(Date)
        });

        expect(createdSteps[1]).toEqual({
            id: expect.stringMatching(/^step-\d+$/),
            workflowId,
            stepName: 'step2',
            status: 'pending',
            data: { foo: "2" },
            retryCount: 0,
            retryDelayMs: 1000,
            orderIndex: 1,
            createdAt: expect.any(Date),
            updatedAt: expect.any(Date)
        });
    });

    it('should generate unique step IDs', async () => {
        const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', { foo: 'data1' }, [
            { name: 'step1', data: { foo: 'data1' } },
            { name: 'step1', data: { foo: 'data1' } },
        ]);

        const steps = storage.getSteps();
        expect(steps[0].id).not.toBe(steps[1].id);
    });


    describe('pullPendingSteps', () => {
        it('should return empty array when no pending steps', async () => {
            const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', { foo: 'data1' }, []);

            const result = await storage.pullPendingSteps(workflowId, 10);
            expect(result).toEqual([]);
        });

        it('should pull pending steps and change status to running', async () => {
            const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', {}, [
                { name: 'step1', data: { foo: 'data1' } },
                { name: 'step2', data: { foo: 'data2' } }
            ]);

            const pending = await storage.pullPendingSteps(workflowId, 10);
            expect(pending).toHaveLength(2);
            expect(pending[0].status).toBe('running');
            expect(pending[1].status).toBe('running');

            // Verify internal state changed
            const steps = storage.getSteps();
            expect(steps[0].status).toBe('running');
            expect(steps[1].status).toBe('running');
        });

        it('should respect the limit parameter', async () => {
            const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', {}, [
                { name: 'step1', data: { foo: 'data1' } },
                { name: 'step2', data: { foo: 'data2' } },
                { name: 'step3', data: { foo: 'data3' } }
            ]);

            const pending = await storage.pullPendingSteps(workflowId, 2);
            expect(pending).toHaveLength(2);

            // Only first 2 should be running
            const steps = storage.getSteps();
            expect(steps.filter(s => s.status === 'running')).toHaveLength(2);
            expect(steps.filter(s => s.status === 'pending')).toHaveLength(1);
        });

        it('should only pull steps for the specified workflow', async () => {
            const { workflowId: workflowId1 } = await storage.scheduleWorkflowWithSteps('workflow1', { foo: 'data1' }, [{ name: 'step1', data: { foo: 'data1' } }]);
            const { workflowId: workflowId2 } = await storage.scheduleWorkflowWithSteps('workflow2', { foo: 'data2' }, [{ name: 'step2', data: { foo: 'data2' } }]);

            const steps1 = await storage.pullPendingSteps(workflowId1, 10);
            expect(steps1).toHaveLength(1);
            expect(steps1[0].stepName).toBe('step1');

            // workflow2 steps should still be pending
            const steps2 = storage.getSteps().filter(s => s.workflowId === workflowId2);
            expect(steps2[0].status).toBe('pending');
        });

        describe('updateStepStatus', () => {
            it('should update step status and timestamp', async () => {
                const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', {}, [{ name: 'step1', data: { foo: 'data1' } }]);

                const stepId = storage.getSteps()[0].id;
                const originalStep = storage.getSteps()[0];
                const originalUpdatedAt = originalStep.updatedAt;

                await storage.updateStepStatus(stepId, 'completed');

                const updatedStep = storage.getSteps()[0];
                expect(updatedStep.status).toBe('completed');
                expect(updatedStep.updatedAt).toBeInstanceOf(Date);
                expect(updatedStep.updatedAt.getTime()).toBeGreaterThanOrEqual(originalUpdatedAt.getTime());
            });

            it('should update step data when provided', async () => {
                const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', {}, [{ name: 'step1', data: { foo: 'data1' } }]);

                const stepId = storage.getSteps()[0].id;

                await storage.updateStepStatus(stepId, 'completed', { data: '1' });

                const updatedStep = storage.getSteps()[0];
                expect(updatedStep.status).toBe('completed');
                expect(updatedStep.data).toEqual({ data: '1' });
            });

            it('should not update data when not provided', async () => {
                const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', {}, [{ name: 'step1', data: { foo: 'original-data' } }]);

                const stepId = storage.getSteps()[0].id;

                await storage.updateStepStatus(stepId, 'completed');

                const updatedStep = storage.getSteps()[0];
                expect(updatedStep.data).toEqual({ foo: 'original-data' });
            });

            it('should not throw error for non-existent step', async () => {
                await expect(storage.updateStepStatus('non-existent', 'completed')).resolves.toBeUndefined();
            });
        });

        describe('updateStepData', () => {
            it('should update step data', async () => {
                const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', {}, [
                    { name: 'step1', data: { original: 'data' } }
                ]);

                await storage.pullPendingSteps(workflowId, 1);
                const steps = storage.getSteps();
                const stepId = steps[0].id;

                await storage.updateStepData(stepId, { updated: 'value' });

                const updated = steps[0];
                expect(updated.data).toEqual({ updated: 'value' });
                expect(updated.updatedAt).toBeInstanceOf(Date);
            });

            it('should not throw error for non-existent step', async () => {
                await expect(storage.updateStepData('non-existent', { data: 'test' })).resolves.toBeUndefined();
            });
        });

        describe('getWorkflowInstance', () => {
            it('should return workflow instance for existing workflow', async () => {
                const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', {}, []);

                const result = await storage.getWorkflowInstance(workflowId);

                expect(result).toEqual({
                    id: workflowId,
                    name: 'test-workflow',
                    status: 'pending',
                    data: {},
                    initialData: {},
                    retryCount: 0,
                    retryDelayMs: 1000,
                    priority: 5,
                    createdAt: expect.any(Date),
                    updatedAt: expect.any(Date)
                });
            });

            it('should return null for non-existent workflow', async () => {
                const result = await storage.getWorkflowInstance('non-existent');
                expect(result).toBeNull();
            });
        });

        describe('helper methods', () => {
            it('getWorkflows should return all workflows', async () => {
                await storage.scheduleWorkflowWithSteps('workflow1', { foo: 'data1' }, []);
                await storage.scheduleWorkflowWithSteps('workflow2', { foo: 'data2' }, []);

                const workflows = storage.getWorkflows();
                expect(workflows).toHaveLength(2);
                expect(workflows.map(w => w.name)).toEqual(['workflow1', 'workflow2']);
            });

            it('getSteps should return all steps', async () => {
                const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', {}, [
                    { name: 'step1', data: { foo: 'data1' } },
                    { name: 'step2', data: { foo: 'data2' } }
                ]);

                const steps = storage.getSteps();
                expect(steps).toHaveLength(2);
                expect(steps.map(s => s.stepName)).toEqual(['step1', 'step2']);
            });
        });

        describe('paused workflow names', () => {
            it('should not be paused initially', async () => {
                expect(await storage.isWorkflowNamePaused('test-workflow')).toBe(false);
                expect(await storage.getPausedWorkflowNames()).toEqual([]);
            });

            it('should add a paused workflow name', async () => {
                await storage.addPausedWorkflowName('test-workflow');
                expect(await storage.isWorkflowNamePaused('test-workflow')).toBe(true);
            });

            it('should add multiple paused workflow names', async () => {
                await storage.addPausedWorkflowName('workflow-a');
                await storage.addPausedWorkflowName('workflow-b');
                expect(await storage.isWorkflowNamePaused('workflow-a')).toBe(true);
                expect(await storage.isWorkflowNamePaused('workflow-b')).toBe(true);
                expect(await storage.isWorkflowNamePaused('workflow-c')).toBe(false);
            });

            it('should be idempotent when adding the same name twice', async () => {
                await storage.addPausedWorkflowName('test-workflow');
                await storage.addPausedWorkflowName('test-workflow');
                expect(await storage.isWorkflowNamePaused('test-workflow')).toBe(true);
            });

            it('should remove a paused workflow name', async () => {
                await storage.addPausedWorkflowName('test-workflow');
                expect(await storage.isWorkflowNamePaused('test-workflow')).toBe(true);
                await storage.removePausedWorkflowName('test-workflow');
                expect(await storage.isWorkflowNamePaused('test-workflow')).toBe(false);
            });

            it('should not throw when removing a non-paused name', async () => {
                await expect(storage.removePausedWorkflowName('nonexistent')).resolves.toBeUndefined();
            });

            it('should return all paused workflow names sorted', async () => {
                await storage.addPausedWorkflowName('workflow-b');
                await storage.addPausedWorkflowName('workflow-a');
                await storage.addPausedWorkflowName('workflow-c');
                const names = await storage.getPausedWorkflowNames();
                expect(names).toEqual(['workflow-a', 'workflow-b', 'workflow-c']);
            });
        });

        describe('force start workflow', () => {
            let wfId: string;

            beforeEach(async () => {
                const result = await storage.scheduleWorkflowWithSteps('test-workflow', { counter: 0 }, [
                    { name: 'step-1', data: {}, orderIndex: 0 }
                ]);
                wfId = result.workflowId;
            });

            it('should set force start flag on a workflow', async () => {
                await storage.setForceStartFlag(wfId);

                const wfs = await storage.getForceStartWorkflows(10);
                expect(wfs).toHaveLength(1);
                expect(wfs[0].id).toBe(wfId);
            });

            it('should not return non-pending/non-retry workflows from getForceStartWorkflows', async () => {
                await storage.updateWorkflowStatus(wfId, 'running');
                await storage.setForceStartFlag(wfId);

                const wfs = await storage.getForceStartWorkflows(10);
                expect(wfs).toHaveLength(0);
            });

            it('should return retry workflows from getForceStartWorkflows', async () => {
                await storage.updateWorkflowStatus(wfId, 'retry');
                await storage.setForceStartFlag(wfId);

                const wfs = await storage.getForceStartWorkflows(10);
                expect(wfs).toHaveLength(1);
                expect(wfs[0].id).toBe(wfId);
            });

            it('should respect the limit parameter in getForceStartWorkflows', async () => {
                const result2 = await storage.scheduleWorkflowWithSteps('test-workflow', { counter: 1 }, [
                    { name: 'step-1', data: {}, orderIndex: 0 }
                ]);
                await storage.setForceStartFlag(wfId);
                await storage.setForceStartFlag(result2.workflowId);

                const wfs = await storage.getForceStartWorkflows(1);
                expect(wfs).toHaveLength(1);
            });

            it('should claim a force-start workflow and transition to running', async () => {
                await storage.setForceStartFlag(wfId);

                const claimed = await storage.claimForceStartWorkflow(wfId);
                expect(claimed).not.toBeNull();
                expect(claimed!.id).toBe(wfId);
                expect(claimed!.status).toBe('running');
                expect(claimed!.leasedUntil).toBeDefined();

                const wfs = await storage.getForceStartWorkflows(10);
                expect(wfs).toHaveLength(0);
            });

            it('should return null when claiming a workflow without force start flag', async () => {
                const claimed = await storage.claimForceStartWorkflow(wfId);
                expect(claimed).toBeNull();
            });

            it('should return null when claiming a non-existent workflow', async () => {
                const claimed = await storage.claimForceStartWorkflow('nonexistent-id');
                expect(claimed).toBeNull();
            });

            it('should return null when claiming a workflow not in pending or retry', async () => {
                await storage.setForceStartFlag(wfId);
                await storage.updateWorkflowStatus(wfId, 'running');

                const claimed = await storage.claimForceStartWorkflow(wfId);
                expect(claimed).toBeNull();
            });

            it('should be idempotent when setting force start flag multiple times', async () => {
                await storage.setForceStartFlag(wfId);
                await storage.setForceStartFlag(wfId);

                const claimed = await storage.claimForceStartWorkflow(wfId);
                expect(claimed).not.toBeNull();
            });

            it('should set startedAt when claiming', async () => {
                await storage.setForceStartFlag(wfId);

                const claimed = await storage.claimForceStartWorkflow(wfId);
                expect(claimed!.startedAt).toBeDefined();
            });
        });
    })

    describe('pending purge', () => {
        it('counts only pending runs, and can filter by name and age', async () => {
            await storage.scheduleWorkflowWithSteps('payment:charge', { a: 1 }, []);
            const second = await storage.scheduleWorkflowWithSteps('payment:charge', { a: 2 }, []);
            await storage.scheduleWorkflowWithSteps('report:build', { a: 3 }, []);

            // one charge is moved out of pending, the report too
            await storage.updateWorkflowStatus(second.workflowId, 'running');
            const workflows = storage.getWorkflows();
            const report = workflows.find(w => w.name === 'report:build')!;
            await storage.updateWorkflowStatus(report.id, 'completed');

            expect(await storage.countPendingWorkflows()).toBe(1);
            expect(await storage.countPendingWorkflows({ name: 'payment:charge' })).toBe(1);
            expect(await storage.countPendingWorkflows({ name: 'report:build' })).toBe(0);

            const future = new Date(Date.now() + 60_000);
            expect(await storage.countPendingWorkflows({ olderThan: future })).toBe(1);
            const past = new Date(Date.now() - 60_000);
            expect(await storage.countPendingWorkflows({ olderThan: past })).toBe(0);
        });

        it('deletes only pending runs and their steps', async () => {
            await storage.scheduleWorkflowWithSteps('payment:charge', { a: 1 }, [
                { name: 'step-a', data: { a: 1 } },
            ]);
            const running = await storage.scheduleWorkflowWithSteps('payment:charge', { a: 2 }, [
                { name: 'step-b', data: { a: 2 } },
            ]);
            await storage.updateWorkflowStatus(running.workflowId, 'running');

            const result = await storage.purgePendingWorkflows({ name: 'payment:charge' });
            expect(result.deletedCount).toBe(1);
            expect(storage.getWorkflows().map(w => w.id)).toEqual([running.workflowId]);
            expect(storage.getSteps().map(s => s.stepName)).toEqual(['step-b']);
            expect(await storage.countPendingWorkflows()).toBe(0);
        });

        it('respects the limit', async () => {
            for (let i = 0; i < 5; i++) {
                await storage.scheduleWorkflowWithSteps('bulk:job', { i }, []);
            }
            const first = await storage.purgePendingWorkflows({ limit: 2 });
            expect(first.deletedCount).toBe(2);
            expect(await storage.countPendingWorkflows()).toBe(3);
        });
    });
})
