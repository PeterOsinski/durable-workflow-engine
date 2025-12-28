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

    constructor(private storage: WorkflowStorage) { }

    getCheckInterval(): number {
        return 5 * 60 * 1000; // Check every 5 minutes
    }

    async checkPendingWaits(): Promise<CompletedWait[]> {
        // Get delays due in the next 6 minutes (5 min interval + 1 min buffer)
        const dueBefore = new Date(Date.now() + 6 * 60 * 1000);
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
