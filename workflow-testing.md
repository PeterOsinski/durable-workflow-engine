# Workflow Testing Guide

This guide explains how to write unit tests for workflow steps in isolation and end-to-end workflow tests.

## Testing Strategies

### 1. Step Isolation Testing (Recommended)

Test individual workflow steps without running full workflows. This allows testing step logic, data transformations, logging, and workflow scheduling in isolation.

#### Using the Test Utility

```typescript
import { createMockStepContext } from '../workflow-engine/workflow.test-utils';

describe('My Step', () => {
  it('should transform data correctly', async () => {
    const mockContext = createMockStepContext<MyDeps, MyData, MyRegistry>({
      deps: { /* mock dependencies */ },
      initialData: { /* initial workflow data */ }
    });

    const step = myWorkflow.getSteps().find(s => s.name === 'my-step')!;
    await step.execute(mockContext.context);

    // Assert data changes
    expect(mockContext.getDataChanges()).toEqual([{ /* expected changes */ }]);

    // Assert scheduled workflows
    expect(mockContext.getScheduledWorkflows()).toEqual([
      { name: 'other-workflow', data: { /* expected data */ } }
    ]);

    // Assert logging
    expect(mockContext.getLogger().logger.info).toHaveBeenCalledWith('message');
  });
});
```

#### Mock Context Features

- **Data Tracking**: `getDataChanges()` returns all data mutations made via `setData()`
- **Workflow Scheduling**: `getScheduledWorkflows()` returns all workflows scheduled via `scheduleWorkflow()`
- **Current Data**: `getCurrentData()` returns the current workflow data state
- **Logger Access**: `getLogger()` provides access to the mock logger for assertions

### 2. End-to-End Workflow Testing

Test complete workflows from start to finish using the `WorkflowWorker`. This tests the full execution flow including step sequencing and error handling.

```typescript
describe('Workflow Integration', () => {
  it('should execute complete workflow', async () => {
    // Setup workflow and manager
    const manager = new WorkflowManager(storage);
    manager.registerWorkflow('test-workflow', workflow);

    // Schedule and run
    const result = await manager.scheduleWorkflow('test-workflow', initialData);
    await worker.runWorkflow(result.workflowId);

    // Assert final state
    expect(storage.getWorkflows()[0].status).toBe('completed');
  });
});
```

## Example Test Structure

```
workflows/
├── my-workflow.ts          # Workflow definition
├── my-workflow.test.ts     # Step isolation tests
└── integration.test.ts     # End-to-end tests
```

## Best Practices

### Step Isolation Tests
- Test each step independently
- Mock external dependencies (APIs, databases, etc.)
- Verify data transformations
- Check conditional logic branches
- Assert logging behavior
- Validate workflow scheduling

### Integration Tests
- Test complete user journeys
- Verify step sequencing
- Test error handling and recovery
- Check performance requirements
- Validate external system interactions

### Test Data
- Use realistic but minimal test data
- Create data factories for complex objects
- Use property-based testing for edge cases
- Test both success and failure scenarios

## Running Tests

```bash
# Run all tests
npm test

# Run specific test file
npm test workflows/my-workflow.test.ts

# Run with coverage
npm test -- --coverage
