import { Pool } from 'pg';
import { WorkflowInstance, StepInstance, WorkflowStatus, StepStatus, WorkflowDataObject, ScheduleWorkflowOptions } from '../../workflow';
import { WorkflowStorage } from "../storage";
import { generateSchemaSQL } from './schema';

export class PsqlWorkflowStorage implements WorkflowStorage {
    private initialized = false;

    constructor(private pool: Pool) { }

    /**
     * Initialize the storage by creating necessary tables and indexes
     */
    async initialize(): Promise<void> {
        if (this.initialized) return;

        const schemas = generateSchemaSQL();

        for (const schemaSQL of schemas) {
            await this.pool.query(schemaSQL);
        }

        this.initialized = true;
    }

    async scheduleWorkflow(workflowName: string, initialData: WorkflowDataObject, options?: ScheduleWorkflowOptions): Promise<{ workflowId: string }> {
        await this.initialize();

        const client = await this.pool.connect();
        try {
            await client.query('BEGIN');

            const workflowResult = await client.query(
                'INSERT INTO workflow_instances (name, status, data, retry_count, retry_delay_ms, custom_id, execute_after, trace_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id',
                [workflowName, 'pending', initialData, 0, 1000, options?.customId, options?.executeAfter, options?.traceId]
            );
            const workflowId = workflowResult.rows[0].id;

            await client.query('COMMIT');
            return { workflowId };
        } catch (error) {
            await client.query('ROLLBACK');
            throw error;
        } finally {
            client.release();
        }
    }

    async pullPendingWorkflows(limit: number, workflowName?: string): Promise<WorkflowInstance[]> {
        await this.initialize();

        const client = await this.pool.connect();
        try {
            await client.query('BEGIN');

            let query = `SELECT id,
                    name,
                    status,
                    data,
                    status_messages,
                    status_data,
                    retry_count,
                    retry_delay_ms,
                    custom_id,
                    execute_after,
                    trace_id,
                    leased_until,
                    created_at,
                    updated_at
                FROM workflow_instances
                WHERE (status = $1 OR (
                    status = $2 AND (leased_until IS NULL OR leased_until < Now()))
                ) AND
                    (execute_after IS NULL OR execute_after <= Now())`;

            const params: any[] = ['pending', 'running'];

            if (workflowName) {
                query += ' AND name = $' + (params.length + 1);
                params.push(workflowName);
            }

            query += ` ORDER BY created_at
                LIMIT $${params.length + 1}
                FOR UPDATE SKIP LOCKED`;

            params.push(limit);

            const result = await client.query(query, params);

            if (result.rows.length > 0) {
                const ids = result.rows.map(r => r.id);
                const leasedUntil = new Date(Date.now() + 5 * 60 * 1000); // 5 minutes from now
                await client.query(
                    'UPDATE workflow_instances SET status = $1, leased_until = $2, updated_at = NOW() WHERE id = ANY($3)',
                    ['running', leasedUntil, ids]
                );
            }

            await client.query('COMMIT');

            return result.rows.map(row => ({
                id: row.id,
                name: row.name,
                status: 'running' as WorkflowStatus,
                data: row.data,
                statusMessages: row.status_messages,
                statusData: row.status_data,
                retryCount: row.retry_count,
                retryDelayMs: row.retry_delay_ms,
                customId: row.custom_id || undefined,
                executeAfter: row.execute_after || undefined,
                traceId: row.trace_id || undefined,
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
        await this.initialize();

        await this.pool.query(
            'UPDATE workflow_instances SET status = $1, updated_at = NOW() WHERE id = $2',
            [status, workflowId]
        );
    }

    async updateWorkflowData(workflowId: string, data: WorkflowDataObject): Promise<void> {
        await this.initialize();

        await this.pool.query(
            'UPDATE workflow_instances SET data = $1, updated_at = NOW() WHERE id = $2',
            [data, workflowId]
        );
    }

    async updateWorkflowStatusMessage(workflowId: string, statusMessage?: string, statusData?: Record<string, unknown>): Promise<void> {
        await this.initialize();

        await this.pool.query(
            'UPDATE workflow_instances SET status_messages = $1, status_data = $2, updated_at = NOW() WHERE id = $3',
            [statusMessage, statusData, workflowId]
        );
    }

    async abortRemainingSteps(workflowId: string, currentStepId?: string): Promise<void> {
        await this.initialize();

        const query = currentStepId
            ? 'UPDATE step_instances SET status = $1, updated_at = NOW() WHERE workflow_id = $2 AND id != $3 AND status NOT IN ($4, $5, $6)'
            : 'UPDATE step_instances SET status = $1, updated_at = NOW() WHERE workflow_id = $2 AND status NOT IN ($3, $4, $5)';
        const params = currentStepId
            ? ['aborted', workflowId, currentStepId, 'completed', 'failed', 'aborted']
            : ['aborted', workflowId, 'completed', 'failed', 'aborted'];

        await this.pool.query(query, params);
    }

    async pullPendingSteps(workflowId: string, limit: number): Promise<StepInstance[]> {
        await this.initialize();

        const client = await this.pool.connect();
        try {
            await client.query('BEGIN');

            const result = await client.query(
                'SELECT id, workflow_id, step_name, status, data, status_messages, status_data, retry_count, retry_delay_ms, retry_after, leased_until, created_at, updated_at FROM step_instances WHERE workflow_id = $1 AND (status = $2 OR (status = $3 AND (leased_until IS NULL OR leased_until < NOW()))) AND (retry_after IS NULL OR retry_after < NOW()) ORDER BY created_at LIMIT $4 FOR UPDATE SKIP LOCKED',
                [workflowId, 'pending', 'running', limit]
            );

            if (result.rows.length > 0) {
                const ids = result.rows.map(r => r.id);
                const leasedUntil = new Date(Date.now() + 5 * 60 * 1000); // 5 minutes from now
                await client.query(
                    'UPDATE step_instances SET status = $1, leased_until = $2, updated_at = NOW() WHERE id = ANY($3)',
                    ['running', leasedUntil, ids]
                );
            }

            await client.query('COMMIT');

            return result.rows.map(row => ({
                id: row.id,
                workflowId: row.workflow_id,
                stepName: row.step_name,
                status: 'running' as StepStatus,
                data: row.data,
                statusMessages: row.status_messages,
                statusData: row.status_data,
                retryCount: row.retry_count,
                retryDelayMs: row.retry_delay_ms,
                retryAfter: row.retry_after,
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

    async updateStepStatus(stepId: string, status: StepStatus, data?: WorkflowDataObject): Promise<void> {
        await this.initialize();

        const query = data !== undefined
            ? 'UPDATE step_instances SET status = $1, data = $2, updated_at = NOW() WHERE id = $3'
            : 'UPDATE step_instances SET status = $1, updated_at = NOW() WHERE id = $2';
        const params = data !== undefined ? [status, data, stepId] : [status, stepId];

        await this.pool.query(query, params);
    }

    async updateStepStatusMessage(stepId: string, statusMessage?: string, statusData?: Record<string, unknown>): Promise<void> {
        await this.initialize();

        await this.pool.query(
            'UPDATE step_instances SET status_messages = $1, status_data = $2, updated_at = NOW() WHERE id = $3',
            [statusMessage, statusData, stepId]
        );
    }

    // Additional methods for managing steps
    async createStepInstances(workflowId: string, steps: { name: string; data: WorkflowDataObject }[]): Promise<void> {
        await this.initialize();

        const client = await this.pool.connect();
        try {
            await client.query('BEGIN');

            for (const step of steps) {
                await client.query(
                    'INSERT INTO step_instances (workflow_id, step_name, status, data, retry_count, retry_delay_ms) VALUES ($1, $2, $3, $4, $5, $6)',
                    [workflowId, step.name, 'pending', step.data, 0, 1000]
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
        await this.initialize();

        const result = await this.pool.query(
            'SELECT id, name, status, data, status_messages, status_data, retry_count, retry_delay_ms, custom_id, execute_after, trace_id, created_at, updated_at FROM workflow_instances WHERE id = $1',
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
            statusMessages: row.status_messages,
            statusData: row.status_data,
            retryCount: row.retry_count,
            retryDelayMs: row.retry_delay_ms,
            customId: row.custom_id || undefined,
            executeAfter: row.execute_after || undefined,
            traceId: row.trace_id || undefined,
            createdAt: row.created_at,
            updatedAt: row.updated_at
        };
    }

    async findWorkflow(id?: string, customId?: string): Promise<WorkflowInstance | null> {
        await this.initialize();

        if (!id && !customId) {
            return null;
        }

        let query = 'SELECT id, name, status, data, status_messages, status_data, retry_count, retry_delay_ms, custom_id, execute_after, trace_id, created_at, updated_at FROM workflow_instances WHERE ';
        const params: any[] = [];
        const conditions: string[] = [];

        if (id) {
            conditions.push('id = $' + (params.length + 1));
            params.push(id);
        }

        if (customId) {
            conditions.push('custom_id = $' + (params.length + 1));
            params.push(customId);
        }

        query += conditions.join(' OR ');

        const result = await this.pool.query(query, params);

        if (result.rows.length === 0) {
            return null;
        }

        const row = result.rows[0];
        return {
            id: row.id,
            name: row.name,
            status: row.status as WorkflowStatus,
            data: row.data,
            statusMessages: row.status_messages,
            statusData: row.status_data,
            retryCount: row.retry_count,
            retryDelayMs: row.retry_delay_ms,
            customId: row.custom_id || undefined,
            executeAfter: row.execute_after || undefined,
            traceId: row.trace_id || undefined,
            createdAt: row.created_at,
            updatedAt: row.updated_at
        };
    }

    async updateWorkflowError(workflowId: string, errorMessage?: string, errorDetails?: string): Promise<void> {
        await this.initialize();

        await this.pool.query(
            'UPDATE workflow_instances SET error_message = $1, error_details = $2, updated_at = NOW() WHERE id = $3',
            [errorMessage, errorDetails, workflowId]
        );
    }

    async updateStepError(stepId: string, errorMessage?: string, errorDetails?: string): Promise<void> {
        await this.initialize();

        await this.pool.query(
            'UPDATE step_instances SET error_message = $1, error_details = $2, updated_at = NOW() WHERE id = $3',
            [errorMessage, errorDetails, stepId]
        );
    }

    async incrementStepRetryCount(stepId: string): Promise<void> {
        await this.initialize();

        await this.pool.query(
            'UPDATE step_instances SET retry_count = retry_count + 1, updated_at = NOW() WHERE id = $1',
            [stepId]
        );
    }

    async scheduleStepRetry(stepId: string, retryAfter: Date): Promise<void> {
        await this.initialize();

        await this.pool.query(
            'UPDATE step_instances SET status = $1, retry_after = $2, updated_at = NOW() WHERE id = $3',
            ['pending', retryAfter, stepId]
        );
    }

    async getStepInstance(workflowId: string, stepName: string): Promise<StepInstance | null> {
        await this.initialize();

        const result = await this.pool.query(
            'SELECT id, workflow_id, step_name, status, data, status_messages, status_data, retry_count, retry_delay_ms, retry_after, created_at, updated_at FROM step_instances WHERE workflow_id = $1 AND step_name = $2',
            [workflowId, stepName]
        );

        if (result.rows.length === 0) {
            return null;
        }

        const row = result.rows[0];
        return {
            id: row.id,
            workflowId: row.workflow_id,
            stepName: row.step_name,
            status: row.status as StepStatus,
            data: row.data,
            statusMessages: row.status_messages,
            statusData: row.status_data,
            retryCount: row.retry_count,
            retryDelayMs: row.retry_delay_ms,
            retryAfter: row.retry_after,
            createdAt: row.created_at,
            updatedAt: row.updated_at
        };
    }

    async extendWorkflowLease(workflowId: string, leasedUntil: Date): Promise<void> {
        await this.initialize();

        await this.pool.query(
            'UPDATE workflow_instances SET leased_until = $1, updated_at = NOW() WHERE id = $2',
            [leasedUntil, workflowId]
        );
    }

    async extendStepLease(stepId: string, leasedUntil: Date): Promise<void> {
        await this.initialize();

        await this.pool.query(
            'UPDATE step_instances SET leased_until = $1, updated_at = NOW() WHERE id = $2',
            [leasedUntil, stepId]
        );
    }
}
