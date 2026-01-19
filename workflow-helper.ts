import { isOneOf, WorkflowStatus } from "./workflow";

export class WorkflowHelper {
    constructor() { }

    static isStatusFinal(status: WorkflowStatus): boolean {
        return isOneOf(status, this.getFinalStatuses());
    }

    static getFinalStatuses(): WorkflowStatus[] {
        return ['aborted', 'completed', 'failed'];
    }

    static isFinalStatusSuccsess(status: WorkflowStatus): boolean | undefined {
        if (!this.isStatusFinal(status)) {
            return;
        }

        return isOneOf<WorkflowStatus>(status, ['completed']);
    }
}
