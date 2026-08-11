import { WaitHandler, TimeDelayResult, WaitOptions, WaitHandlerContext, CompletedWait } from '../wait-registry';
import { WorkflowStorage } from '../storage/storage';

export interface TimeDelay {
    id: string;
    workflowId: string;
    completionTime: Date;
    createdAt: Date;
}

export class TimeDelayWaitHandler implements WaitHandler<'time-delay'> {
    readonly type = 'time-delay';

    constructor(
        private storage: WorkflowStorage,
        private checkIntervalMs: number = 60 * 1000 // Default 1 minute
    ) { }

    getCheckInterval(): number {
        return this.checkIntervalMs;
    }

    async checkPendingWaits(): Promise<CompletedWait[]> {
        // Get delays due in the next X minutes + 1
        const dueBefore = new Date(Date.now() + this.getCheckInterval() + 60 * 1000);
        const dueDelays = await this.getDelaysDueBefore(dueBefore);

        const completedWaits: CompletedWait[] = [];

        for (const delay of dueDelays) {
            const result = await this.checkCompletion(delay.id, { workflowId: delay.workflowId });
            if (result) {
                completedWaits.push({
                    workflowId: delay.workflowId,
                    waitType: this.type,
                    waitId: delay.id,
                    result
                });
                // Clean up the delay record
                await this.deleteDelay(delay.id);
            }
        }

        return completedWaits;
    }

    async checkCompletion(delayId: string, ctx: WaitHandlerContext): Promise<TimeDelayResult | null> {
        const delay = await this.getDelay(delayId);
        if (!delay) return null;

        // Only resolve if the delay belongs to THIS workflow.
        // If it belongs to a different (stale) workflow, clean it up.
        if (delay.workflowId !== ctx.workflowId) {
            await this.deleteDelay(delayId);
            return null;
        }

        if (new Date() >= delay.completionTime) {
            return {
                type: 'time-delay',
                delayId,
                completedAt: new Date()
            };
        }

        return null; // Not complete yet
    }

    async setupWait(delayId: string, options: WaitOptions, ctx: WaitHandlerContext): Promise<void> {
        const delaySeconds = options.customData?.delaySeconds as number || 3600; // Default 1 hour
        const completionTime = new Date(Date.now() + delaySeconds * 1000);

        const existingDelay = await this.getDelay(delayId);
        if (existingDelay) {
            // Delete any existing delay with this id (may be from a previous workflow)
            await this.deleteDelay(delayId);
        }

        await this.createDelay({
            id: delayId,
            workflowId: ctx.workflowId!,
            completionTime,
            createdAt: new Date()
        });
    }

    async cancelWait(delayId: string, ctx: WaitHandlerContext): Promise<void> {
        await this.deleteDelay(delayId);
    }

    // Storage methods - these would need to be implemented in WorkflowStorage
    private async createDelay(delay: TimeDelay): Promise<void> {
        // This would be added to WorkflowStorage interface
        await (this.storage as any).createTimeDelay(delay);
    }

    private async getDelay(delayId: string): Promise<TimeDelay | null> {
        return await (this.storage as any).getTimeDelay(delayId);
    }

    private async getDelaysDueBefore(dueBefore: Date): Promise<TimeDelay[]> {
        return await (this.storage as any).getTimeDelaysDueBefore(dueBefore);
    }

    private async deleteDelay(delayId: string): Promise<void> {
        await (this.storage as any).deleteTimeDelay(delayId);
    }
}
