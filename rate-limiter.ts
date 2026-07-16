export type WorkflowRateLimits<Registry = Record<string, any>> = {
    [K in keyof Registry]?: {
        maxConcurrent?: number;
    };
};

export interface RateLimiter {
    canStartWorkflow(workflowName: string): boolean;
    recordWorkflowStart(workflowName: string): void;
    recordWorkflowEnd(workflowName: string): void;
    getActiveCount(workflowName: string): number;
    getTotalActiveCount(): number;
    getWorkflowLimit(workflowName: string): number | undefined;
    getGlobalLimit(): number | undefined;
    getAllActiveCounts(): Record<string, number>;
}

export class InMemoryRateLimiter implements RateLimiter {
    private activeWorkflows = new Map<string, number>();

    constructor(
        private limits: WorkflowRateLimits,
        private globalLimit?: number
    ) {
        // Validate that no negative limits are provided
        if (globalLimit !== undefined && globalLimit < 0) {
            throw new Error('Global limit cannot be negative');
        }

        for (const [workflowName, config] of Object.entries(limits)) {
            if (!config) {
                continue
            }
            if (config.maxConcurrent && config.maxConcurrent < 0) {
                throw new Error(`Workflow limit for '${workflowName}' cannot be negative`);
            }
        }
    }

    canStartWorkflow(workflowName: string): boolean {
        const currentActive = this.activeWorkflows.get(workflowName) || 0;
        const workflowLimit = this.limits[workflowName]?.maxConcurrent;

        // Check workflow-specific limit first
        if (workflowLimit !== undefined) {
            // Negative limits are treated as unlimited
            if (workflowLimit < 0) {
                // No workflow-specific limit, fall through to global limit check
            } else if (workflowLimit === 0) {
                // Zero limit blocks all workflows
                return false;
            } else {
                // Positive limits are enforced
                if (currentActive >= workflowLimit) {
                    return false;
                }
            }
        } else if (this.globalLimit !== undefined) {
            // If no workflow-specific limit, check global limit
            const totalActive = this.getTotalActiveCount();
            if (totalActive >= this.globalLimit) {
                return false;
            }
        }

        return true;
    }

    recordWorkflowStart(workflowName: string): void {
        const current = this.activeWorkflows.get(workflowName) || 0;
        this.activeWorkflows.set(workflowName, current + 1);
    }

    recordWorkflowEnd(workflowName: string): void {
        const current = this.activeWorkflows.get(workflowName) || 0;
        if (current > 0) {
            this.activeWorkflows.set(workflowName, current - 1);
        }
    }

    getActiveCount(workflowName: string): number {
        return this.activeWorkflows.get(workflowName) || 0;
    }

    getTotalActiveCount(): number {
        let total = 0;
        for (const count of this.activeWorkflows.values()) {
            total += count;
        }
        return total;
    }

    getWorkflowLimit(workflowName: string): number | undefined {
        return this.limits[workflowName]?.maxConcurrent;
    }

    getGlobalLimit(): number | undefined {
        return this.globalLimit;
    }

    getAllActiveCounts(): Record<string, number> {
        const result: Record<string, number> = {};
        for (const [name, count] of this.activeWorkflows.entries()) {
            if (count > 0) {
                result[name] = count;
            }
        }
        return result;
    }
}
