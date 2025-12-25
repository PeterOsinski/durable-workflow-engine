export class WorkflowSuspendedError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'WorkflowSuspendedError';
    }
}
