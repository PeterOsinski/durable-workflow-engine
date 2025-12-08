import { describe, it, expect } from 'vitest';
import { createMockStepContext } from '../../workflow-engine/workflow.test-utils';
import { ExampleData, ExampleDependencies, myworkflow, MyWorkflowRegistry } from './example';


describe('Example Workflow Steps', () => {
    describe('blah step', () => {
        it('should update data when dep returns foo', async () => {
            const mockContext = createMockStepContext<ExampleDependencies, ExampleData, MyWorkflowRegistry>({
                deps: { mydep: () => 'foo' },
                initialData: { foo: 'initial' }
            });

            const step = myworkflow.getSteps().find(s => s.name === 'blah')!;
            await step.execute(mockContext.context);

            expect(mockContext.getDataChanges()).toEqual([{ foo: 'update' }]);
            expect(mockContext.getCurrentData()).toEqual({ foo: 'update' });
        });

        it('should not update data when dep returns different value', async () => {
            const mockContext = createMockStepContext<ExampleDependencies, ExampleData, MyWorkflowRegistry>({
                deps: { mydep: () => 'bar' },
                initialData: { foo: 'initial' }
            });

            const step = myworkflow.getSteps().find(s => s.name === 'blah')!;
            await step.execute(mockContext.context);

            expect(mockContext.getDataChanges()).toEqual([]);
            expect(mockContext.getCurrentData()).toEqual({ foo: 'initial' });
        });
    });

    describe('blah2 step', () => {
        it('should log and schedule workflow when data is updated', async () => {
            const mockContext = createMockStepContext<ExampleDependencies, ExampleData, MyWorkflowRegistry>({
                deps: { mydep: () => 'foo' },
                initialData: { foo: 'update' }
            });

            const step = myworkflow.getSteps().find(s => s.name === 'blah2')!;
            await step.execute(mockContext.context);

            expect(mockContext.getLogger().logger.info).toHaveBeenCalledWith("Updated!");
            expect(mockContext.getScheduledWorkflows()).toEqual([
                { name: 'my-workflow-2', data: { bar: 'asd' } }
            ]);
        });

        it('should not log when data is not updated', async () => {
            const mockContext = createMockStepContext<ExampleDependencies, ExampleData, MyWorkflowRegistry>({
                deps: { mydep: () => 'foo' },
                initialData: { foo: 'not-updated' }
            });

            const step = myworkflow.getSteps().find(s => s.name === 'blah2')!;
            await step.execute(mockContext.context);

            expect(mockContext.getLogger().logger.info).not.toHaveBeenCalled();
            expect(mockContext.getScheduledWorkflows()).toEqual([
                { name: 'my-workflow-2', data: { bar: 'asd' } }
            ]);
        });
    });
});
