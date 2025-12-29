import { WorkflowStatus, StepStatus } from './workflow';

export class StepStateMachine {
    private static readonly transitions: Record<StepStatus, StepStatus[]> = {
        pending: ['running', 'completed', 'failed', 'aborted', 'waiting'], // Allow direct completion/failure/abort for error conditions
        running: ['completed', 'failed', 'aborted', 'retry', 'waiting'],
        waiting: ['running'], // Allow resumption from waiting
        retry: ['running'],
        completed: [], // terminal state
        failed: [],    // terminal state
        aborted: []    // terminal state
    };

    /**
     * Check if a transition from one status to another is valid
     */
    static canTransition(from: StepStatus, to: StepStatus): boolean {
        // Allow any transition to the same status (idempotent updates)
        if (from === to) {
            return true;
        }

        const validTransitions = this.transitions[from] || [];
        return validTransitions.includes(to);
    }

    /**
     * Check if a status is a terminal state (no further transitions allowed)
     */
    static isTerminal(status: StepStatus): boolean {
        const validTransitions = this.transitions[status] || [];
        return validTransitions.length === 0;
    }

    /**
     * Get all valid next states for a given status
     */
    static getValidTransitions(from: StepStatus): StepStatus[] {
        return [...(this.transitions[from] || [])];
    }

    /**
     * Validate a status transition and throw an error if invalid
     */
    static validateTransition(from: StepStatus, to: StepStatus): void {
        if (!this.canTransition(from, to)) {
            throw new Error(`Invalid step status transition: ${from} → ${to}`);
        }
    }
}

export class WorkflowStateMachine {
    private static readonly transitions: Record<WorkflowStatus, WorkflowStatus[]> = {
        pending: ['running', 'completed', 'failed', 'aborted', 'waiting'], // Allow direct completion/failure/abort/waiting for test scenarios and error conditions
        running: ['completed', 'failed', 'aborted', 'waiting'],
        waiting: ['running', 'aborted'],
        completed: [], // terminal state
        failed: [],    // terminal state
        aborted: [],   // terminal state
        retry: ['running']
    };

    /**
     * Check if a transition from one status to another is valid
     */
    static canTransition(from: WorkflowStatus, to: WorkflowStatus): boolean {
        // Allow any transition to the same status (idempotent updates)
        if (from === to) {
            return true;
        }

        const validTransitions = this.transitions[from] || [];
        return validTransitions.includes(to);
    }

    /**
     * Check if a status is a terminal state (no further transitions allowed)
     */
    static isTerminal(status: WorkflowStatus): boolean {
        const validTransitions = this.transitions[status] || [];
        return validTransitions.length === 0;
    }

    /**
     * Get all valid next states for a given status
     */
    static getValidTransitions(from: WorkflowStatus): WorkflowStatus[] {
        return [...(this.transitions[from] || [])];
    }

    /**
     * Validate a status transition and throw an error if invalid
     */
    static validateTransition(from: WorkflowStatus, to: WorkflowStatus): void {
        if (!this.canTransition(from, to)) {
            throw new Error(`Invalid workflow status transition: ${from} → ${to}`);
        }
    }
}
