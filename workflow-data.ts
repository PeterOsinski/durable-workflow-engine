import { z } from "zod";

export class BasicWorkflowData<S extends z.ZodTypeAny> implements WorkflowData<z.infer<S>> {
    constructor(public readonly schema: S) { }

    async serialize(data: z.infer<S>): Promise<string> {
        const result = this.schema.safeParse(data);
        if (!result.success) {
            throw new Error(`Invalid data: ${result.error.message}`);
        }
        return JSON.stringify(result.data);
    }

    async deserialize(data: string): Promise<z.infer<S>> {
        const parsed = JSON.parse(data);
        const result = this.schema.safeParse(parsed);
        if (!result.success) {
            throw new Error(`Invalid data: ${result.error.message}`);
        }
        return result.data;
    }
}
export interface WorkflowData<T> { serialize: (data: T) => Promise<string>; deserialize: (data: string) => Promise<T>; }
