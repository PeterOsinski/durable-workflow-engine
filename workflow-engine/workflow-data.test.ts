import { describe, it, expect, beforeEach } from 'vitest';
import { z } from 'zod';
import { BasicWorkflowData } from './workflow-data';

describe('BasicWorkflowData', () => {
    const schema = z.object({
        name: z.string(),
        age: z.number()
    });
    let workflowData: BasicWorkflowData<typeof schema>;

    beforeEach(() => {
        workflowData = new BasicWorkflowData(schema);
    });

    describe('serialize', () => {
        it('should serialize valid data successfully', async () => {
            const validData = { name: 'John', age: 30 };
            const result = await workflowData.serialize(validData);
            expect(result).toBe(JSON.stringify(validData));
        });

        it('should throw error for invalid data', async () => {
            const invalidData = { name: 'John', age: 'thirty' } as any; // age should be number
            await expect(workflowData.serialize(invalidData)).rejects.toThrow('Invalid data');
        });
    });

    describe('deserialize', () => {
        it('should deserialize valid JSON string successfully', async () => {
            const validJson = JSON.stringify({ name: 'Jane', age: 25 });
            const result = await workflowData.deserialize(validJson);
            expect(result).toEqual({ name: 'Jane', age: 25 });
        });

        it('should throw error for invalid JSON string', async () => {
            const invalidJson = '{ invalid json }';
            await expect(workflowData.deserialize(invalidJson)).rejects.toThrow();
        });

        it('should throw error for valid JSON but invalid data according to schema', async () => {
            const validJsonButInvalidData = JSON.stringify({ name: 'Jane', age: 'twenty-five' }); // age should be number
            await expect(workflowData.deserialize(validJsonButInvalidData)).rejects.toThrow('Invalid data');
        });
    });
});
