import { WorkflowInstance, StepInstance, WorkflowStatus, StepStatus, WorkflowDataObject, ScheduleWorkflowOptions, DEFAULT_WORKFLOW_PRIORITY, normalizeWorkflowPriority } from '../../workflow';
import { WorkflowStorage, ListWorkflowsOptions, WorkflowDateField, WorkflowPauseMode, WorkflowPurgeFilter } from "../storage";
import { generateSchemaSQL } from './schema';
import { WaitOptions, WaitOptionsForType, WaitType } from '../../wait-registry';
import { WorkflowHelper } from '../../workflow-helper';
import { DbPool, DbPoolClient, ILogger, NoopLogger } from '../../contracts';

/** WHERE clause for pending-run purges: status is always pending; name and age are optional. */
function buildPendingPurgeWhere(filter: WorkflowPurgeFilter = {}): { clause: string; params: unknown[] } {
    const where = ["status = 'pending'"];
    const params: unknown[] = [];
    if (filter.name) {
        params.push(filter.name);
        where.push(`name = $${params.length}`);
    }
    if (filter.olderThan) {
        params.push(filter.olderThan);
        where.push(`created_at < $${params.length}`);
    }
    return { clause: where.join(' and '), params };
}

export class PsqlWorkflowStorage implements WorkflowStorage {
    private initialized = false;

    constructor(private pool: DbPool, private logger: ILogger = new NoopLogger()) { }

    /**
     * Initialize the storage by creating necessary tables and indexes
     */
    async initialize(): Promise<void> {
        if (this.initialized) return;

        const schemas = generateSchemaSQL();

        for (const schemaSQL of schemas) {
            await this.executeQuery(schemaSQL);
        }

        this.initialized = true;
    }

    protected async executeQuery(queryText: string, params?: any[]) {
        const startTime = Date.now();
        try {
            const result = await this.pool.query(queryText, params);
            const duration = Date.now() - startTime;

            this.logger.debug(`Query`, {
                queryText, duration
                //params
            });

            return result;
        } catch (error) {
            const duration = Date.now() - startTime;
            this.logger.error(`Query error`, {
                queryText, duration, error,
                //params
            })
            throw error;
        }
    }

    private async executeTransaction<T>(callback: (client: DbPoolClient) => Promise<T>): Promise<T> {
        const client = await this.pool.connect();
        try {
            await client.query('BEGIN');
            const result = await callback(client);
            await client.query('COMMIT');
            return result;
        } catch (error) {
            await client.query('ROLLBACK');
            throw error;
        } finally {
            client.release();
        }
    }

    async scheduleWorkflowWithSteps(workflowName: string, initialData: WorkflowDataObject, steps: { name: string; data: WorkflowDataObject; orderIndex?: number }[], options?: ScheduleWorkflowOptions): Promise<{ workflowId: string }> {
        await this.initialize();

        return this.executeTransaction(async (client) => {
            // Insert workflow
            const workflowResult = await client.query(
                'INSERT INTO workflow_instances (name, status, data, initial_data, retry_count, retry_delay_ms, custom_id, execute_after, trace_id, started_at, priority) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id',
                [workflowName, 'pending', initialData, initialData, 0, 1000, options?.customId, options?.executeAfter, options?.traceId, null, options?.priority !== undefined ? normalizeWorkflowPriority(options.priority) : DEFAULT_WORKFLOW_PRIORITY]
            );
            const workflowId = workflowResult.rows[0].id;

            // Insert steps in same transaction
            const stepsWithIndices = steps.map((step, index) => ({
                ...step,
                orderIndex: step.orderIndex ?? index
            }));

            for (const step of stepsWithIndices) {
                await client.query(
                    'INSERT INTO step_instances (workflow_id, step_name, status, data, retry_count, retry_delay_ms, order_index) VALUES ($1, $2, $3, $4, $5, $6, $7)',
                    [workflowId, step.name, 'pending', step.data, 0, 1000, step.orderIndex]
                );
            }

            return { workflowId };
        });
    }

    async pullPendingWorkflows(limit: number, workflowName?: string | string[]): Promise<WorkflowInstance[]> {
        await this.initialize();

        return this.executeTransaction(async (client) => {
            let query = `SELECT id,
                    name,
                    status,
                    data,
                    initial_data,
                    status_messages,
                    status_data,
                    retry_count,
                    retry_delay_ms,
                    custom_id,
                    execute_after,
                    trace_id,
                    priority,
                    leased_until,
                    created_at,
                    updated_at,
                    started_at,
                    finished_at
                FROM workflow_instances
                WHERE (status = $1 OR (
                    status = $2 AND (leased_until IS NULL OR leased_until < Now())) OR (
                    status = $3 AND (execute_after IS NULL OR execute_after <= Now()))
                ) AND
                    (execute_after IS NULL OR execute_after <= Now())`;

            const params: any[] = ['pending', 'running', 'retry'];

            if (workflowName !== undefined) {
                if (typeof workflowName === 'string') {
                    query += ' AND name = $' + (params.length + 1);
                    params.push(workflowName);
                } else if (workflowName.length > 0) {
                    const placeholders = workflowName.map((_, i) => '$' + (params.length + i + 1));
                    query += ` AND name IN (${placeholders.join(', ')})`;
                    params.push(...workflowName);
                } else {
                    // Empty array — match nothing
                    query += ' AND false';
                }
            }

            query += ` ORDER BY priority DESC, created_at ASC
                LIMIT $${params.length + 1}
                FOR UPDATE SKIP LOCKED`;

            params.push(limit);

            const result = await client.query(query, params);

            if (result.rows.length > 0) {
                const ids = result.rows.map(r => r.id);
                const leasedUntil = new Date(Date.now() + 5 * 60 * 1000); // 5 minutes from now
                await client.query(
                    'UPDATE workflow_instances SET status = $1, leased_until = $2, started_at = COALESCE(started_at, NOW()), updated_at = NOW() WHERE id = ANY($3)',
                    ['running', leasedUntil, ids]
                );
            }

            return result.rows.map(row => (this.mapRowToWorkflow(row, 'running')));
        });
    }

    async updateWorkflowStatus(workflowId: string, status: WorkflowStatus): Promise<void> {
        await this.initialize();

        // Build update query with timestamp logic
        let setParts: string[] = ['status = $1', 'updated_at = NOW()'];
        const params: any[] = [status, workflowId];
        let paramIndex = 2;

        // Set startedAt when status becomes 'running' (if not already set)
        if (status === 'running') {
            setParts.push(`started_at = COALESCE(started_at, NOW())`);
        }

        // Set finishedAt when status becomes final (if not already set)
        if (WorkflowHelper.isStatusFinal(status)) {
            setParts.push(`finished_at = COALESCE(finished_at, NOW())`);
        }

        const query = `UPDATE workflow_instances SET ${setParts.join(', ')} WHERE id = $${paramIndex}`;

        await this.executeQuery(query, params);
    }

    async updateWorkflowData(workflowId: string, data: WorkflowDataObject): Promise<void> {
        await this.initialize();

        await this.executeQuery(
            'UPDATE workflow_instances SET data = $1, updated_at = NOW() WHERE id = $2',
            [data, workflowId]
        );
    }

    async updateWorkflowStatusMessage(workflowId: string, statusMessage?: string, statusData?: Record<string, unknown>): Promise<void> {
        await this.initialize();

        await this.executeQuery(
            'UPDATE workflow_instances SET status_messages = $1, status_data = $2, updated_at = NOW() WHERE id = $3',
            [statusMessage, statusData, workflowId]
        );
    }

    async updateWorkflowExecuteAfter(workflowId: string, executeAfter: Date): Promise<void> {
        await this.initialize();

        await this.executeQuery(
            'UPDATE workflow_instances SET execute_after = $1, updated_at = NOW() WHERE id = $2',
            [executeAfter, workflowId]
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

        await this.executeQuery(query, params);
    }

    async pullPendingSteps(workflowId: string, limit: number, now?: Date): Promise<StepInstance[]> {
        await this.initialize();

        return this.executeTransaction(async (client) => {
            // Use provided timestamp or database NOW() for consistency
            const timeCondition = now ? `<= $${5}` : `<= NOW()`;
            const timeValue = now ? [now] : [];

            const result = await client.query(
                `SELECT
                    id, workflow_id, step_name, status, data, status_messages,
                    status_data, retry_count, retry_delay_ms, retry_after, leased_until,
                    order_index, created_at, updated_at, started_at, finished_at
                FROM step_instances
                WHERE workflow_id = $1 AND (
                    status = $2 OR (status = $3 AND
                    (leased_until IS NULL OR leased_until < ${now ? '$5' : 'NOW()'}))) AND (retry_after IS NULL OR retry_after ${timeCondition}
                ) ORDER BY
                order_index LIMIT $4 FOR UPDATE SKIP LOCKED`,
                [workflowId, 'pending', 'running', limit, ...timeValue]
            );

            if (result.rows.length > 0) {
                const ids = result.rows.map(r => r.id);
                const leasedUntil = new Date(Date.now() + 5 * 60 * 1000); // 5 minutes from now
                await client.query(
                    'UPDATE step_instances SET status = $1, leased_until = $2, updated_at = NOW(), started_at = COALESCE(started_at, NOW()) WHERE id = ANY($3)',
                    ['running', leasedUntil, ids]
                );
            }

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
                updatedAt: row.updated_at,
                orderIndex: row.order_index,
                startedAt: row.started_at || undefined,
                finishedAt: row.finished_at || undefined
            }));
        });
    }

    async updateStepStatus(stepId: string, status: StepStatus, data?: WorkflowDataObject): Promise<void> {
        await this.initialize();

        // Build update query with timestamp logic
        let setParts: string[] = ['status = $1', 'updated_at = NOW()'];
        const params: any[] = [status];
        let paramIndex = 2;

        if (data !== undefined) {
            setParts.push(`data = $${paramIndex++}`);
            params.push(data);
        }

        // Set startedAt when status becomes 'running' (if not already set)
        if (status === 'running') {
            setParts.push(`started_at = COALESCE(started_at, NOW())`);
        }

        // Set finishedAt when status becomes final (if not already set)
        if (WorkflowHelper.isStatusFinal(status)) {
            setParts.push(`finished_at = COALESCE(finished_at, NOW())`);
        }

        const query = `UPDATE step_instances SET ${setParts.join(', ')} WHERE id = $${paramIndex}`;
        params.push(stepId);

        await this.executeQuery(query, params);
    }

    async updateStepData(stepId: string, data: WorkflowDataObject): Promise<void> {
        await this.initialize();
        await this.executeQuery(
            'UPDATE step_instances SET data = $1, updated_at = NOW() WHERE id = $2',
            [data, stepId]
        );
    }

    async updateStepStatusMessage(stepId: string, statusMessage?: string, statusData?: Record<string, unknown>): Promise<void> {
        await this.initialize();

        await this.executeQuery(
            'UPDATE step_instances SET status_messages = $1, status_data = $2, updated_at = NOW() WHERE id = $3',
            [statusMessage, statusData, stepId]
        );
    }

    private mapRowToWorkflow(row: any, status?: WorkflowStatus): WorkflowInstance {
        return {
            id: row.id,
            name: row.name,
            status: status || row.status as WorkflowStatus,
            data: row.data,
            initialData: row.initial_data ?? row.data,
            statusMessages: row.status_messages || undefined,
            statusData: row.status_data || undefined,
            retryCount: row.retry_count,
            retryDelayMs: row.retry_delay_ms,
            customId: row.custom_id || undefined,
            executeAfter: row.execute_after || undefined,
            traceId: row.trace_id || undefined,
            priority: row.priority ?? DEFAULT_WORKFLOW_PRIORITY,
            leasedUntil: row.leased_until || undefined,
            createdAt: row.created_at,
            updatedAt: row.updated_at,
            startedAt: row.started_at || undefined,
            finishedAt: row.finished_at || undefined
        }
    }

    private workflowInstanceSelect(): string {
        return 'id, name, status, data, initial_data, status_messages, status_data, retry_count, retry_delay_ms, custom_id, execute_after, trace_id, priority, leased_until, created_at, updated_at, started_at, finished_at'
    }

    async getWorkflowInstance(workflowId: string): Promise<WorkflowInstance | null> {
        await this.initialize();

        const result = await this.executeQuery(
            'SELECT ' + this.workflowInstanceSelect() + ' FROM workflow_instances WHERE id = $1',
            [workflowId]
        );

        if (result.rows.length === 0) {
            return null;
        }

        const row = result.rows[0];
        return this.mapRowToWorkflow(row);
    }

    async getWorkflowInstancesByTraceId(traceId: string): Promise<WorkflowInstance[]> {
        await this.initialize();

        const result = await this.executeQuery(
            'SELECT ' + this.workflowInstanceSelect() + ' FROM workflow_instances WHERE trace_id = $1',
            [traceId]
        );

        return result.rows.map(row => (this.mapRowToWorkflow(row)));
    }

    async getWorkflowInstancesByIds(workflowIds: string[]): Promise<WorkflowInstance[]> {
        await this.initialize();

        if (workflowIds.length === 0) {
            return [];
        }

        const result = await this.executeQuery(
            'SELECT ' + this.workflowInstanceSelect() + ' FROM workflow_instances WHERE id = ANY($1)',
            [workflowIds]
        );

        return result.rows.map(row => (this.mapRowToWorkflow(row)));
    }

    async findWorkflow(id?: string, customId?: string): Promise<WorkflowInstance | null> {
        await this.initialize();

        if (!id && !customId) {
            return null;
        }

        let query = 'SELECT ' + this.workflowInstanceSelect() + ' FROM workflow_instances WHERE ';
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

        const result = await this.executeQuery(query, params);

        if (result.rows.length === 0) {
            return null;
        }

        const row = result.rows[0];
        return this.mapRowToWorkflow(row);
    }

    async listWorkflows(options?: ListWorkflowsOptions): Promise<{ workflows: WorkflowInstance[]; total: number }> {
        await this.initialize();

        const limit = options?.limit || 50;
        const offset = options?.offset || 0;

        // Build WHERE conditions
        const conditions: string[] = [];
        const params: any[] = [];

        if (options?.status) {
            conditions.push(`status = $${params.length + 1}`);
            params.push(options.status);
        }

        if (options?.name) {
            conditions.push(`name = $${params.length + 1}`);
            params.push(options.name);
        }

        if (options?.priority !== undefined) {
            conditions.push(`priority = $${params.length + 1}`);
            params.push(options.priority);
        }

        if (options?.traceId) {
            conditions.push(`trace_id = $${params.length + 1}`);
            params.push(options.traceId);
        }

        if (options?.createdAfter) {
            conditions.push(`created_at >= $${params.length + 1}`);
            params.push(options.createdAfter);
        }

        if (options?.createdBefore) {
            conditions.push(`created_at <= $${params.length + 1}`);
            params.push(options.createdBefore);
        }

        const dateColumn = this.dateColumn(options?.dateField);

        if (options?.dateFrom) {
            conditions.push(`${dateColumn} >= $${params.length + 1}`);
            params.push(options.dateFrom);
        }

        if (options?.dateTo) {
            conditions.push(`${dateColumn} <= $${params.length + 1}`);
            params.push(options.dateTo);
        }

        const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

        // Get total count
        const countQuery = `SELECT COUNT(*) as total FROM workflow_instances ${whereClause}`;
        const countResult = await this.executeQuery(countQuery, params);
        const total = parseInt(countResult.rows[0].total);

        const sortColumn = this.dateColumn(options?.sortBy);
        const sortOrder = options?.sortOrder === 'asc' ? 'ASC' : 'DESC';

        // Get workflows with pagination
        const selectQuery = `
            SELECT ${this.workflowInstanceSelect()}
            FROM workflow_instances
            ${whereClause}
            ORDER BY ${sortColumn} ${sortOrder} NULLS LAST, id ${sortOrder}
            LIMIT $${params.length + 1} OFFSET $${params.length + 2}
        `;

        params.push(limit, offset);
        const result = await this.executeQuery(selectQuery, params);

        const workflows = result.rows.map(row => (this.mapRowToWorkflow(row)));

        return { workflows, total };
    }

    private dateColumn(field?: WorkflowDateField): string {
        switch (field) {
            case 'updated_at':
                return 'updated_at';
            case 'started_at':
                return 'started_at';
            case 'finished_at':
                return 'finished_at';
            case 'created_at':
            default:
                return 'created_at';
        }
    }

    async getWorkflowStatusCounts(dateFrom: Date, dateTo: Date): Promise<Array<{ name: string; status: string; count: number }>> {
        await this.initialize();

        const query = `
            SELECT name, status, COUNT(*)::int as count
            FROM workflow_instances
            WHERE created_at >= $1 AND created_at <= $2
            GROUP BY name, status
            ORDER BY name, status
        `;

        const result = await this.executeQuery(query, [dateFrom, dateTo]);
        return result.rows;
    }

    async getPendingWorkflowPriorityCounts(dateFrom: Date, dateTo: Date): Promise<Array<{ name: string; priority: number; count: number }>> {
        await this.initialize();

        const query = `
            SELECT name, priority, COUNT(*)::int as count
            FROM workflow_instances
            WHERE created_at >= $1 AND created_at <= $2 AND status = 'pending'
            GROUP BY name, priority
            ORDER BY name, priority DESC
        `;

        const result = await this.executeQuery(query, [dateFrom, dateTo]);
        return result.rows;
    }

    async getWorkflowCountsByStatus(workflowName?: string, statuses?: WorkflowStatus[]): Promise<Array<{ status: string; count: number }>> {
        await this.initialize();

        const params: any[] = [];
        const conditions: string[] = [];

        if (workflowName) {
            conditions.push(`name = $${params.length + 1}`);
            params.push(workflowName);
        }

        if (statuses && statuses.length > 0) {
            conditions.push(`status = ANY($${params.length + 1}::varchar[])`);
            params.push(statuses);
        }

        const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

        const query = `
            SELECT status, COUNT(*)::int as count
            FROM workflow_instances
            ${whereClause}
            GROUP BY status
            ORDER BY status
        `;

        const result = await this.executeQuery(query, params);
        return result.rows;
    }

    async getStepStatusCounts(workflowName: string, dateFrom: Date, dateTo: Date): Promise<Array<{ stepName: string; status: string; count: number }>> {
        await this.initialize();

        const query = `
            SELECT si.step_name as "stepName", si.status, COUNT(*)::int as count
            FROM step_instances si
            JOIN workflow_instances wi ON si.workflow_id = wi.id
            WHERE wi.name = $1 AND wi.created_at >= $2 AND wi.created_at <= $3
            GROUP BY si.step_name, si.status
            ORDER BY si.step_name, si.status
        `;

        const result = await this.executeQuery(query, [workflowName, dateFrom, dateTo]);
        return result.rows;
    }

    async updateWorkflowError(workflowId: string, errorMessage?: string, errorDetails?: string): Promise<void> {
        await this.initialize();

        await this.executeQuery(
            'UPDATE workflow_instances SET error_message = $1, error_details = $2, updated_at = NOW() WHERE id = $3',
            [errorMessage, errorDetails, workflowId]
        );
    }

    async updateStepError(stepId: string, errorMessage?: string, errorDetails?: string): Promise<void> {
        await this.initialize();

        await this.executeQuery(
            'UPDATE step_instances SET error_message = $1, error_details = $2, updated_at = NOW() WHERE id = $3',
            [errorMessage, errorDetails, stepId]
        );
    }

    async incrementStepRetryCount(stepId: string): Promise<void> {
        await this.initialize();

        await this.executeQuery(
            'UPDATE step_instances SET retry_count = retry_count + 1, updated_at = NOW() WHERE id = $1',
            [stepId]
        );
    }

    async scheduleStepRetry(stepId: string, retryAfter: Date, workflowId?: string): Promise<void> {
        await this.initialize();

        return this.executeTransaction(async (client) => {
            // Schedule step retry
            await client.query(
                'UPDATE step_instances SET status = $1, retry_after = $2, updated_at = NOW() WHERE id = $3',
                ['pending', retryAfter, stepId]
            );

            // If workflowId provided, suspend workflow immediately
            if (workflowId) {
                await client.query(
                    'UPDATE workflow_instances SET status = $1, execute_after = $2, updated_at = NOW() WHERE id = $3',
                    ['retry', retryAfter, workflowId]
                );
            }
        });
    }

    async getStepInstance(workflowId: string, stepName: string): Promise<StepInstance | null> {
        await this.initialize();

        const result = await this.executeQuery(
            'SELECT id, workflow_id, step_name, status, data, status_messages, status_data, retry_count, retry_delay_ms, retry_after, order_index, created_at, updated_at, started_at, finished_at FROM step_instances WHERE workflow_id = $1 AND step_name = $2',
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
            statusMessages: row.status_messages || undefined,
            statusData: row.status_data || undefined,
            retryCount: row.retry_count,
            retryDelayMs: row.retry_delay_ms,
            retryAfter: row.retry_after,
            createdAt: row.created_at,
            updatedAt: row.updated_at,
            orderIndex: row.order_index,
            startedAt: row.started_at || undefined,
            finishedAt: row.finished_at || undefined
        };
    }

    async getWorkflowSteps(workflowId: string, status?: StepStatus): Promise<StepInstance[]> {
        await this.initialize();

        let query = 'SELECT id, workflow_id, step_name, status, data, status_messages, status_data, retry_count, retry_delay_ms, retry_after, order_index, created_at, updated_at, started_at, finished_at FROM step_instances WHERE workflow_id = $1';
        const params: any[] = [workflowId];

        if (status) {
            query += ' AND status = $2';
            params.push(status);
        }

        query += ' ORDER BY order_index';

        const result = await this.executeQuery(query, params);

        return result.rows.map(row => ({
            id: row.id,
            workflowId: row.workflow_id,
            stepName: row.step_name,
            status: row.status as StepStatus,
            data: row.data,
            statusMessages: row.status_messages || undefined,
            statusData: row.status_data || undefined,
            retryCount: row.retry_count,
            retryDelayMs: row.retry_delay_ms,
            retryAfter: row.retry_after,
            createdAt: row.created_at,
            updatedAt: row.updated_at,
            orderIndex: row.order_index,
            startedAt: row.started_at || undefined,
            finishedAt: row.finished_at || undefined
        }));
    }

    async extendWorkflowLease(workflowId: string, leasedUntil: Date): Promise<void> {
        await this.initialize();

        await this.executeQuery(
            'UPDATE workflow_instances SET leased_until = $1, updated_at = NOW() WHERE id = $2',
            [leasedUntil, workflowId]
        );
    }

    async extendStepLease(stepId: string, leasedUntil: Date): Promise<void> {
        await this.initialize();

        await this.executeQuery(
            'UPDATE step_instances SET leased_until = $1, updated_at = NOW() WHERE id = $2',
            [leasedUntil, stepId]
        );
    }

    // Group management methods
    async createWorkflowGroup(name?: string, waitingWorkflowId?: string): Promise<string> {
        await this.initialize();

        const result = await this.executeQuery(
            'INSERT INTO workflow_groups (name, waiting_workflow_id) VALUES ($1, $2) RETURNING id',
            [name || null, waitingWorkflowId]
        );
        return result.rows[0].id;
    }

    async addWorkflowToGroup(groupId: string, workflowId: string): Promise<void> {
        await this.initialize();

        try {
            return await this.executeTransaction(async (client) => {
                // Insert the workflow into the group
                const insertResult = await client.query(
                    'INSERT INTO workflow_group_members (group_id, workflow_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
                    [groupId, workflowId]
                );

                // If the insert actually added a row (not a conflict), increment total_tasks
                if (insertResult.rowCount && insertResult.rowCount > 0) {
                    await client.query(
                        'UPDATE workflow_groups SET total_tasks = total_tasks + 1, updated_at = NOW() WHERE id = $1',
                        [groupId]
                    );
                }
            });
        } catch (error) {
            // Ignore foreign key constraint violations - this matches the expected behavior
            // where operations on non-existent entities should be graceful
        }
    }

    async incrementGroupCompletedTasks(groupId: string): Promise<void> {
        await this.initialize();

        try {
            await this.executeQuery(`
                UPDATE workflow_groups
                SET completed_tasks = completed_tasks + 1,
                    status = CASE WHEN completed_tasks + 1 + failed_tasks >= total_tasks THEN 'completed' ELSE 'active' END,
                    updated_at = NOW()
                WHERE id = $1
            `, [groupId]);
        } catch (error) {
            // Ignore errors for non-existent groups
        }
    }

    async incrementGroupFailedTasks(groupId: string): Promise<void> {
        await this.initialize();

        try {
            await this.executeQuery(`
                UPDATE workflow_groups
                SET failed_tasks = failed_tasks + 1,
                    status = CASE WHEN completed_tasks + failed_tasks + 1 >= total_tasks THEN 'failed' ELSE 'active' END,
                    updated_at = NOW()
                WHERE id = $1
            `, [groupId]);
        } catch (error) {
            // Ignore errors for non-existent groups
        }
    }

    async getWorkflowGroup(groupId: string): Promise<import("../storage").WorkflowGroup | null> {
        await this.initialize();

        const result = await this.executeQuery(
            'SELECT id, name, total_tasks, completed_tasks, failed_tasks, waiting_workflow_id, status, created_at, updated_at FROM workflow_groups WHERE id = $1',
            [groupId]
        );

        if (result.rows.length === 0) {
            return null;
        }

        const row = result.rows[0];
        return {
            id: row.id,
            name: row.name || undefined,
            totalTasks: row.total_tasks,
            completedTasks: row.completed_tasks,
            failedTasks: row.failed_tasks,
            waitingWorkflowId: row.waiting_workflow_id,
            status: row.status,
            createdAt: row.created_at,
            updatedAt: row.updated_at
        };
    }

    async getWorkflowsInGroup(groupId: string): Promise<WorkflowInstance[]> {
        await this.initialize();

        const result = await this.executeQuery(`
            SELECT wi.* FROM workflow_instances wi
            JOIN workflow_group_members wgm ON wi.id = wgm.workflow_id
            WHERE wgm.group_id = $1
        `, [groupId]);

        return result.rows.map(row => (this.mapRowToWorkflow(row)));
    }

    async setGroupWaitingWorkflow(groupId: string, workflowId: string | null): Promise<void> {
        await this.initialize();

        try {
            await this.executeQuery(
                'UPDATE workflow_groups SET waiting_workflow_id = $1, updated_at = NOW() WHERE id = $2',
                [workflowId, groupId]
            );
        } catch (error) {
            // Ignore errors for non-existent groups or workflows
        }
    }

    async getWorkflowGroupsForWorkflow(workflowId: string): Promise<string[]> {
        await this.initialize();

        const result = await this.executeQuery(
            'SELECT group_id FROM workflow_group_members WHERE workflow_id = $1',
            [workflowId]
        );
        return result.rows.map((row: any) => row.group_id);
    }

    // Time delay management methods
    async createTimeDelay(delay: { id: string; workflowId: string; completionTime: Date; createdAt: Date }): Promise<void> {
        await this.initialize();

        await this.executeQuery(
            'INSERT INTO time_delays (id, workflow_id, completion_time, created_at) VALUES ($1, $2, $3, $4)',
            [delay.id, delay.workflowId, delay.completionTime, delay.createdAt]
        );
    }

    async getTimeDelay(delayId: string): Promise<{ id: string; workflowId: string; completionTime: Date; createdAt: Date } | null> {
        await this.initialize();

        const result = await this.executeQuery(
            'SELECT id, workflow_id, completion_time, created_at FROM time_delays WHERE id = $1',
            [delayId]
        );

        if (result.rows.length === 0) {
            return null;
        }

        const row = result.rows[0];
        return {
            id: row.id,
            workflowId: row.workflow_id,
            completionTime: row.completion_time,
            createdAt: row.created_at
        };
    }

    async getTimeDelaysDueBefore(dueBefore: Date): Promise<Array<{ id: string; workflowId: string; completionTime: Date; createdAt: Date }>> {
        await this.initialize();

        const result = await this.executeQuery(
            'SELECT id, workflow_id, completion_time, created_at FROM time_delays WHERE completion_time <= $1 ORDER BY completion_time',
            [dueBefore]
        );

        return result.rows.map(row => ({
            id: row.id,
            workflowId: row.workflow_id,
            completionTime: row.completion_time,
            createdAt: row.created_at
        }));
    }

    async deleteTimeDelay(delayId: string): Promise<void> {
        await this.initialize();

        await this.executeQuery(
            'DELETE FROM time_delays WHERE id = $1',
            [delayId]
        );
    }

    // Wait state management methods
    async createWaitState(workflowId: string, waitInfo: { type: string; id: string; timeoutAt?: Date; options: WaitOptions<unknown> }): Promise<void> {
        await this.initialize();

        await this.executeQuery(
            'INSERT INTO wait_states (workflow_id, wait_type, wait_id, timeout_at, options, status) VALUES ($1, $2, $3, $4, $5, $6)',
            [workflowId, waitInfo.type, waitInfo.id, waitInfo.timeoutAt, waitInfo.options, 'waiting']
        );
    }

    async getWaitState<T extends WaitType>(workflowId: string): Promise<{ type: string; id: string; timeoutAt?: Date; options: WaitOptionsForType<T>; status: 'waiting' | 'completed' | 'cancelled'; result?: any; completedAt?: Date } | null> {
        await this.initialize();

        const result = await this.executeQuery(
            'SELECT wait_type, wait_id, timeout_at, options, status, result, completed_at FROM wait_states WHERE workflow_id = $1',
            [workflowId]
        );

        if (result.rows.length === 0) {
            return null;
        }

        const row = result.rows[0];
        return {
            type: row.wait_type,
            id: row.wait_id,
            timeoutAt: row.timeout_at || undefined,
            options: {
                ...row.options,
                nextCheckAt: row.options?.nextCheckAt ? new Date(row.options.nextCheckAt) : undefined
            },
            status: row.status,
            result: row.result,
            completedAt: row.completed_at
        };
    }

    async updateWaitState(workflowId: string, updates: Partial<{ status: 'waiting' | 'completed' | 'cancelled'; result: any; completedAt: Date; timeoutAt: Date; options: any }>): Promise<void> {
        await this.initialize();

        const setParts: string[] = [];
        const values: any[] = [];
        let paramIndex = 1;

        if (updates.status !== undefined) {
            setParts.push(`status = $${paramIndex++}`);
            values.push(updates.status);
        }
        if (updates.result !== undefined) {
            setParts.push(`result = $${paramIndex++}`);
            values.push(updates.result);
        }
        if (updates.completedAt !== undefined) {
            setParts.push(`completed_at = $${paramIndex++}`);
            values.push(updates.completedAt);
        }
        if (updates.timeoutAt !== undefined) {
            setParts.push(`timeout_at = $${paramIndex++}`);
            values.push(updates.timeoutAt);
        }
        if (updates.options !== undefined) {
            setParts.push(`options = $${paramIndex++}`);
            values.push(updates.options);
        }

        if (setParts.length > 0) {
            setParts.push('updated_at = NOW()');
            const query = `UPDATE wait_states SET ${setParts.join(', ')} WHERE workflow_id = $${paramIndex}`;
            values.push(workflowId);
            await this.executeQuery(query, values);
        }
    }

    async deleteWaitState(workflowId: string): Promise<void> {
        await this.initialize();

        await this.executeQuery(
            'DELETE FROM wait_states WHERE workflow_id = $1',
            [workflowId]
        );
    }

    // Idempotent once-action results (per step)
    async getOnceResult(workflowId: string, stepName: string, actionName: string, actionKey: string): Promise<unknown> {
        await this.initialize();

        const result = await this.executeQuery(
            'SELECT result FROM step_once_results WHERE workflow_id = $1 AND step_name = $2 AND action_name = $3 AND action_key = $4',
            [workflowId, stepName, actionName, actionKey]
        );

        if (result.rows.length === 0) {
            return undefined;
        }

        return result.rows[0].result;
    }

    async saveOnceResult(workflowId: string, stepName: string, actionName: string, actionKey: string, result: unknown): Promise<void> {
        await this.initialize();

        await this.executeQuery(
            'INSERT INTO step_once_results (workflow_id, step_name, action_name, action_key, result) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (workflow_id, step_name, action_name, action_key) DO NOTHING',
            [workflowId, stepName, actionName, actionKey, JSON.stringify(result)]
        );
    }

    async getExpiredWaitStates(beforeDate: Date): Promise<Array<{ workflowId: string; type: string; id: string; timeoutAt: Date; options: WaitOptions<unknown> }>> {
        await this.initialize();

        const result = await this.executeQuery(
            'SELECT workflow_id, wait_type, wait_id, timeout_at, options FROM wait_states WHERE status = $1 AND timeout_at IS NOT NULL AND timeout_at <= $2',
            ['waiting', beforeDate]
        );

        return result.rows.map(row => ({
            workflowId: row.workflow_id,
            type: row.wait_type,
            id: row.wait_id,
            timeoutAt: row.timeout_at,
            options: {
                ...row.options,
                // Convert nextCheckAt from ISO string to Date object if present
                nextCheckAt: row.options?.nextCheckAt ? new Date(row.options.nextCheckAt) : undefined
            },
        }));
    }

    async deleteCompletedWaitStatesOlderThan(cutoffDate: Date): Promise<void> {
        await this.initialize();

        await this.executeQuery(
            'DELETE FROM wait_states WHERE status = $1 AND completed_at < $2',
            ['completed', cutoffDate]
        );
    }

    async getPendingWaitStatesByType(waitType: string, dueBefore: Date): Promise<Array<{ workflowId: string; waitId: string; options: WaitOptions<unknown> }>> {
        await this.initialize();

        const result = await this.executeQuery(
            `SELECT workflow_id, wait_id, options
             FROM wait_states
             WHERE wait_type = $1
               AND status = $2
               AND options->>'nextCheckAt' IS NOT NULL
               AND options->>'nextCheckAt' <= $3`,
            [waitType, 'waiting', dueBefore.toISOString()]
        );

        return result.rows.map(row => ({
            workflowId: row.workflow_id,
            waitId: row.wait_id,
            options: {
                ...row.options,
                nextCheckAt: row.options?.nextCheckAt ? new Date(row.options.nextCheckAt) : undefined
            },
        }));
    }

    // Pending purge

    async countPendingWorkflows(filter: WorkflowPurgeFilter = {}): Promise<number> {
        await this.initialize();
        const { clause, params } = buildPendingPurgeWhere(filter);
        const result = await this.executeQuery(
            `SELECT count(*)::int AS c FROM workflow_instances WHERE ${clause}`,
            params
        );
        return Number(result.rows[0]?.c ?? 0);
    }

    async purgePendingWorkflows(filter: WorkflowPurgeFilter = {}): Promise<{ deletedCount: number }> {
        await this.initialize();

        const limit = filter.limit ?? 1000;
        if (!Number.isInteger(limit) || limit <= 0 || limit > 100000) {
            throw new Error('Invalid limit parameter');
        }

        const { clause, params } = buildPendingPurgeWhere(filter);
        // Only `pending` runs are touched. Steps, wait states, time delays and
        // group membership rows cascade from workflow_instances.
        const result = await this.executeQuery(
            `WITH rows_to_delete AS (
                SELECT id FROM workflow_instances
                WHERE ${clause}
                LIMIT ${limit}
            )
            DELETE FROM workflow_instances
            WHERE id IN (SELECT id FROM rows_to_delete)`,
            params
        );

        return { deletedCount: result.rowCount || 0 };
    }

    // Data cleanup methods
    async deleteCompletedWorkflowsOlderThan(olderThan: Date, limit: number): Promise<{ deletedCount: number }> {
        await this.initialize();

        // Validate limit parameter
        if (!Number.isInteger(limit) || limit <= 0 || limit > 100000) {
            throw new Error('Invalid limit parameter');
        }

        // Use CTE to limit the rows to delete
        const result = await this.executeQuery(
            `WITH rows_to_delete AS (
                SELECT id FROM workflow_instances
                WHERE status = $1 AND finished_at < $2
                LIMIT ${limit}
            )
            DELETE FROM workflow_instances
            WHERE id IN (SELECT id FROM rows_to_delete)`,
            ['completed', olderThan]
        );

        return { deletedCount: result.rowCount || 0 };
    }

    async deleteOrphanedWorkflowGroupsOlderThan(olderThan: Date, limit: number): Promise<{ deletedCount: number }> {
        await this.initialize();

        // Validate limit parameter
        if (!Number.isInteger(limit) || limit <= 0 || limit > 10000) {
            throw new Error('Invalid limit parameter');
        }

        // Delete workflow groups that have no members (orphaned groups) and are older than the cutoff
        const result = await this.executeQuery(
            `WITH rows_to_delete AS (
                SELECT id FROM workflow_groups
                WHERE id NOT IN (
                    SELECT DISTINCT group_id FROM workflow_group_members
                ) AND updated_at < $1
                LIMIT ${limit}
            )
            DELETE FROM workflow_groups
            WHERE id IN (SELECT id FROM rows_to_delete)`,
            [olderThan]
        );

        return { deletedCount: result.rowCount || 0 };
    }

    async deleteCompletedWorkflowGroupsOlderThan(olderThan: Date, limit: number): Promise<{ deletedCount: number }> {
        await this.initialize();

        // Validate limit parameter
        if (!Number.isInteger(limit) || limit <= 0 || limit > 10000) {
            throw new Error('Invalid limit parameter');
        }

        const result = await this.executeQuery(
            `WITH rows_to_delete AS (
                SELECT id FROM workflow_groups
                WHERE status = $1 AND updated_at < $2
                LIMIT ${limit}
            )
            DELETE FROM workflow_groups
            WHERE id IN (SELECT id FROM rows_to_delete)`,
            ['completed', olderThan]
        );

        return { deletedCount: result.rowCount || 0 };
    }

    // Paused workflow names

    async addPausedWorkflowName(name: string, mode: WorkflowPauseMode = 'drain'): Promise<void> {
        await this.initialize();
        await this.executeQuery(
            'INSERT INTO paused_workflow_names (name, mode) VALUES ($1, $2) ON CONFLICT (name) DO UPDATE SET mode = EXCLUDED.mode',
            [name, mode]
        );
    }

    async removePausedWorkflowName(name: string): Promise<void> {
        await this.initialize();
        await this.executeQuery(
            'DELETE FROM paused_workflow_names WHERE name = $1',
            [name]
        );
    }

    async isWorkflowNamePaused(name: string): Promise<boolean> {
        await this.initialize();
        const result = await this.executeQuery(
            'SELECT 1 FROM paused_workflow_names WHERE name = $1',
            [name]
        );
        return (result.rowCount ?? 0) > 0;
    }

    async getPausedWorkflowNames(): Promise<string[]> {
        await this.initialize();
        const result = await this.executeQuery(
            'SELECT name FROM paused_workflow_names ORDER BY name'
        );
        return result.rows.map((row: { name: string }) => row.name);
    }

    async getPausedWorkflowNameModes(): Promise<Array<{ name: string; mode: WorkflowPauseMode }>> {
        await this.initialize();
        const result = await this.executeQuery(
            'SELECT name, mode FROM paused_workflow_names ORDER BY name'
        );
        return result.rows.map((row: { name: string; mode: WorkflowPauseMode }) => ({ name: row.name, mode: row.mode }));
    }

    // Force-start workflow

    async setForceStartFlag(workflowId: string): Promise<void> {
        await this.initialize();
        await this.executeQuery(
            'UPDATE workflow_instances SET force_start = true WHERE id = $1',
            [workflowId]
        );
    }

    async getForceStartWorkflows(limit: number): Promise<WorkflowInstance[]> {
        await this.initialize();
        const result = await this.executeQuery(
            `SELECT ${this.workflowInstanceSelect()}
             FROM workflow_instances
             WHERE force_start = true AND status IN ('pending', 'retry')
             ORDER BY priority DESC, created_at ASC
             LIMIT $1`,
            [limit]
        );
        return result.rows.map(row => this.mapRowToWorkflow(row));
    }

    async claimForceStartWorkflow(workflowId: string): Promise<WorkflowInstance | null> {
        await this.initialize();
        const result = await this.executeQuery(
            `UPDATE workflow_instances
             SET status = 'running',
                 force_start = false,
                 leased_until = NOW() + interval '5 minutes',
                 started_at = COALESCE(started_at, NOW()),
                 updated_at = NOW()
             WHERE id = $1 AND force_start = true AND status IN ('pending', 'retry')
             RETURNING ${this.workflowInstanceSelect()}`,
            [workflowId]
        );
        if (result.rows.length === 0) return null;
        return this.mapRowToWorkflow(result.rows[0], 'running');
    }
}
