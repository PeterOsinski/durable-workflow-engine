export type WorkflowRateLimits<Registry = Record<string, any>> = {
    [K in keyof Registry]?: {
        maxConcurrent?: number;
    };
};

export interface RateLimiter {
    canStartWorkflow(workflowName: string): boolean;
    recordWorkflowStart(workflowName: string, workflowId: string): void;
    recordWorkflowEnd(workflowName: string, workflowId: string): void;
    getActiveCount(workflowName: string): number;
    getTotalActiveCount(): number;
    getWorkflowLimit(workflowName: string): number | undefined;
    getGlobalLimit(): number | undefined;
    getAllActiveCounts(): Record<string, number>;
}

export class InMemoryRateLimiter implements RateLimiter {
    private activeWorkflows = new Map<string, Set<string>>();

    constructor(
        private limits: WorkflowRateLimits,
        private globalLimit?: number
    ) {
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
        const currentActive = this.getActiveCount(workflowName);
        const workflowLimit = this.limits[workflowName]?.maxConcurrent;

        if (workflowLimit !== undefined) {
            if (workflowLimit < 0) {
            } else if (workflowLimit === 0) {
                return false;
            } else {
                if (currentActive >= workflowLimit) {
                    return false;
                }
            }
        } else if (this.globalLimit !== undefined) {
            const totalActive = this.getTotalActiveCount();
            if (totalActive >= this.globalLimit) {
                return false;
            }
        }

        return true;
    }

    recordWorkflowStart(workflowName: string, workflowId: string): void {
        const ids = this.activeWorkflows.get(workflowName);
        if (ids) {
            ids.add(workflowId);
        } else {
            this.activeWorkflows.set(workflowName, new Set([workflowId]));
        }
    }

    recordWorkflowEnd(workflowName: string, workflowId: string): void {
        const ids = this.activeWorkflows.get(workflowName);
        if (ids) {
            ids.delete(workflowId);
            if (ids.size === 0) {
                this.activeWorkflows.delete(workflowName);
            }
        }
    }

    getActiveCount(workflowName: string): number {
        return this.activeWorkflows.get(workflowName)?.size ?? 0;
    }

    getTotalActiveCount(): number {
        let total = 0;
        for (const ids of this.activeWorkflows.values()) {
            total += ids.size;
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
        for (const [name, ids] of this.activeWorkflows.entries()) {
            if (ids.size > 0) {
                result[name] = ids.size;
            }
        }
        return result;
    }
}
