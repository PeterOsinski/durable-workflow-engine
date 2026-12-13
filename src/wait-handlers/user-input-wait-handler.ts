import { WaitHandler, UserInputResult, WaitOptions, WaitHandlerContext, CompletedWait } from '../wait-registry';
import { WorkflowStorage } from '../storage/storage';

export class UserInputWaitHandler implements WaitHandler<'user-input'> {
    readonly type = 'user-input';

    constructor(private storage: WorkflowStorage) { }

    async checkCompletion(inputId: string, ctx: WaitHandlerContext): Promise<UserInputResult | null> {
        return null;
    }

    async setupWait(inputId: string, options: WaitOptions, ctx: WaitHandlerContext): Promise<void> {
    }

    async cancelWait(inputId: string, ctx: WaitHandlerContext): Promise<void> {
        if (ctx.workflowId) {
            await this.storage.deleteWaitState(ctx.workflowId);
        }
    }
}
