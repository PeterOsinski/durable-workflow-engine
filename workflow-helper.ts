import { WorkflowInstance, isOneOf, WorkflowStatus } from "./workflow";

export class WorkflowHelper {
    constructor(private instance: WorkflowInstance) { }

    isStatusFinal(): boolean {
        return isOneOf(this.instance.status, this.getFinalStatuses());
    }

    getFinalStatuses(): WorkflowStatus[] {
        return ['aborted', 'completed', 'failed'];
    }

    isFinalStatusSuccsess(): boolean | undefined {
        if (!this.isStatusFinal()) {
            return;
        }

        return isOneOf<WorkflowStatus>(this.instance.status, ['completed']);
    }
}
