import { isOneOf, StepStatus, WorkflowStatus } from "./workflow";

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

    static getStepFinalStatuses(): StepStatus[] {
        return ['aborted', 'completed', 'failed'];
    }

    static isStepStatusFinal(status: StepStatus): boolean {
        return isOneOf(status, this.getStepFinalStatuses());
    }

    static isStepFinalStatusSuccsess(status: StepStatus): boolean | undefined {
        if (!this.isStepStatusFinal(status)) {
            return;
        }

        return isOneOf<StepStatus>(status, ['completed']);
    }

}
