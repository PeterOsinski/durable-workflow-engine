import z from "zod";

export class BasicWorkflowData<S extends z.ZodTypeAny> implements WorkflowData<z.infer<S>> {
    private data: z.infer<S>;

    constructor(
        private schema: S,
        initialData: z.infer<S>
    ) {
        const result = this.schema.safeParse(initialData);
        if (!result.success) {
            throw new Error(`Invalid initial data: ${result.error.message}`);
        }
        this.data = result.data;
    }

    async serialize(): Promise<string> {
        return JSON.stringify(this.data);
    }

    async deserialize(data: string): Promise<z.infer<S>> {
        const parsed = JSON.parse(data);
        const result = this.schema.safeParse(parsed);
        if (!result.success) {
            throw new Error(`Invalid data: ${result.error.message}`);
        }
        return result.data;
    }

    getData(): z.infer<S> {
        return this.data;
    }
}
export interface WorkflowData<T> { serialize: () => Promise<string>; deserialize: (data: string) => Promise<T>; getData(): T; }

