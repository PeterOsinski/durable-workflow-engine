import { Pool } from 'pg';
import { WorkflowStorage, WorkflowInstance, StepInstance, WorkflowStatus, StepStatus } from './workflow';

export class PsqlWorkflowStorage implements WorkflowStorage {
    constructor(private pool: Pool) { }

    async scheduleWorkflow(workflowName: string, initialData: string): Promise<{ workflowId: string }> {
        const client = await this.pool.connect();
        try {
            await client.query('BEGIN');

            // Insert workflow instance
            const workflowResult = await client.query(
                'INSERT INTO workflow_instances (name, status, data) VALUES ($1, $2, $3) RETURNING id',
                [workflowName, 'pending', initialData]
            );
            const workflowId = workflowResult.rows[0].id;

            // TODO: Insert initial step instances based on workflow definition
            // For now, we'll assume steps are inserted when workflow starts running

            await client.query('COMMIT');
            return { workflowId };
        } catch (error) {
            await client.query('ROLLBACK');
            throw error;
        } finally {
            client.release();
        }
    }

    async pullPendingWorkflows(limit: number): Promise<WorkflowInstance[]> {
        const client = await this.pool.connect();
        try {
            await client.query('BEGIN');

            const result = await client.query(
                'SELECT id, name, status, data, created_at, updated_at FROM workflow_instances WHERE status = $1 ORDER BY created_at LIMIT $2 FOR UPDATE SKIP LOCKED',
                ['pending', limit]
            );

            if (result.rows.length > 0) {
                const ids = result.rows.map(r => r.id);
                await client.query(
                    'UPDATE workflow_instances SET status = $1, updated_at = NOW() WHERE id = ANY($2)',
                    ['running', ids]
                );
            }

            await client.query('COMMIT');

            return result.rows.map(row => ({
                id: row.id,
                name: row.name,
                status: 'running' as WorkflowStatus,
                data: row.data,
                createdAt: row.created_at,
                updatedAt: row.updated_at
            }));
        } catch (error) {
            await client.query('ROLLBACK');
            throw error;
        } finally {
            client.release();
        }
    }

    async updateWorkflowStatus(workflowId: string, status: WorkflowStatus): Promise<void> {
        await this.pool.query(
            'UPDATE workflow_instances SET status = $1, updated_at = NOW() WHERE id = $2',
            [status, workflowId]
        );
    }

    async updateWorkflowData(workflowId: string, data: string): Promise<void> {
        await this.pool.query(
            'UPDATE workflow_instances SET data = $1, updated_at = NOW() WHERE id = $2',
            [data, workflowId]
        );
    }

    async pullPendingSteps(workflowId: string, limit: number): Promise<StepInstance[]> {
        const client = await this.pool.connect();
        try {
            await client.query('BEGIN');

            const result = await client.query(
                'SELECT id, workflow_id, step_name, status, data, created_at, updated_at FROM step_instances WHERE workflow_id = $1 AND status = $2 ORDER BY created_at LIMIT $3 FOR UPDATE SKIP LOCKED',
                [workflowId, 'pending', limit]
            );

            if (result.rows.length > 0) {
                const ids = result.rows.map(r => r.id);
                await client.query(
                    'UPDATE step_instances SET status = $1, updated_at = NOW() WHERE id = ANY($2)',
                    ['running', ids]
                );
            }

            await client.query('COMMIT');

            return result.rows.map(row => ({
                id: row.id,
                workflowId: row.workflow_id,
                stepName: row.step_name,
                status: 'running' as StepStatus,
                data: row.data,
                createdAt: row.created_at,
                updatedAt: row.updated_at
            }));
        } catch (error) {
            await client.query('ROLLBACK');
            throw error;
        } finally {
            client.release();
        }
    }

    async updateStepStatus(stepId: string, status: StepStatus, data?: string): Promise<void> {
        const query = data !== undefined
            ? 'UPDATE step_instances SET status = $1, data = $2, updated_at = NOW() WHERE id = $3'
            : 'UPDATE step_instances SET status = $1, updated_at = NOW() WHERE id = $3';
        const params = data !== undefined ? [status, data, stepId] : [status, stepId];

        await this.pool.query(query, params);
    }

    // Additional methods for managing steps
    async createStepInstances(workflowId: string, steps: { name: string; data: string }[]): Promise<void> {
        const client = await this.pool.connect();
        try {
            await client.query('BEGIN');

            for (const step of steps) {
                await client.query(
                    'INSERT INTO step_instances (workflow_id, step_name, status, data) VALUES ($1, $2, $3, $4)',
                    [workflowId, step.name, 'pending', step.data]
                );
            }

            await client.query('COMMIT');
        } catch (error) {
            await client.query('ROLLBACK');
            throw error;
        } finally {
            client.release();
        }
    }

    async getWorkflowInstance(workflowId: string): Promise<WorkflowInstance | null> {
        const result = await this.pool.query(
            'SELECT id, name, status, data, created_at, updated_at FROM workflow_instances WHERE id = $1',
            [workflowId]
        );

        if (result.rows.length === 0) {
            return null;
        }

        const row = result.rows[0];
        return {
            id: row.id,
            name: row.name,
            status: row.status as WorkflowStatus,
            data: row.data,
            createdAt: row.created_at,
            updatedAt: row.updated_at
        };
    }
}
