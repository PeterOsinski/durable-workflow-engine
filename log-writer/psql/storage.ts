import { Pool } from 'pg';
import { Logger } from '@/utils/logger';
import { WorkflowLogEntry, WorkflowLogQueryStore } from '../../log-writer';
import { generateSchemaSQL } from './schema';

export class PsqlWorkflowLogStorage implements WorkflowLogQueryStore {
    private initialized = false;

    constructor(
        private pool: Pool,
        private logger: Logger = new Logger(undefined, 'psql-workflow-log-storage')
    ) {}

    async initialize(): Promise<void> {
        if (this.initialized) return;

        const schemas = generateSchemaSQL();
        for (const schemaSQL of schemas) {
            await this.pool.query(schemaSQL);
        }

        this.initialized = true;
    }

    async insertBatch(entries: WorkflowLogEntry[]): Promise<void> {
        if (entries.length === 0) return;
        await this.initialize();

        const columns = ['workflow_id', 'step_id', 'workflow_name', 'step_name', 'timestamp', 'level', 'message', 'data', 'seq', 'source'];
        const values: unknown[] = [];
        const placeholders: string[] = [];
        let paramIdx = 1;

        for (const entry of entries) {
            const rowPlaceholders = columns.map(() => `$${paramIdx++}`);
            placeholders.push(`(${rowPlaceholders.join(', ')})`);
            values.push(
                entry.workflowId,
                entry.stepId ?? null,
                entry.workflowName,
                entry.stepName ?? null,
                entry.timestamp,
                entry.level,
                entry.message,
                JSON.stringify(entry.data ?? {}),
                entry.seq ?? 0,
                entry.source ?? 'step'
            );
        }

        const sql = `INSERT INTO workflow_logs (${columns.join(', ')}) VALUES ${placeholders.join(', ')}`;
        await this.pool.query(sql, values);
    }

    private mapRow(row: Record<string, unknown>): WorkflowLogEntry {
        return {
            id: row.id as string,
            workflowId: row.workflow_id as string,
            stepId: (row.step_id as string) ?? undefined,
            workflowName: row.workflow_name as string,
            stepName: (row.step_name as string) ?? undefined,
            timestamp: new Date(row.timestamp as string),
            level: row.level as WorkflowLogEntry['level'],
            message: row.message as string,
            seq: (row.seq as number) ?? 0,
            source: (row.source as WorkflowLogEntry['source']) ?? 'step',
            data: (row.data as Record<string, unknown>) ?? {},
        };
    }

    async findByWorkflowId(workflowId: string, limit = 100): Promise<WorkflowLogEntry[]> {
        await this.initialize();
        const result = await this.pool.query(
            `SELECT * FROM workflow_logs WHERE workflow_id = $1 ORDER BY timestamp DESC, seq DESC LIMIT $2`,
            [workflowId, limit]
        );
        return result.rows.map(r => this.mapRow(r));
    }

    async findByStepId(stepId: string, limit = 100): Promise<WorkflowLogEntry[]> {
        await this.initialize();
        const result = await this.pool.query(
            `SELECT * FROM workflow_logs WHERE step_id = $1 ORDER BY timestamp DESC, seq DESC LIMIT $2`,
            [stepId, limit]
        );
        return result.rows.map(r => this.mapRow(r));
    }

    async findByWorkflowName(workflowName: string, limit = 100): Promise<WorkflowLogEntry[]> {
        await this.initialize();
        const result = await this.pool.query(
            `SELECT * FROM workflow_logs WHERE workflow_name = $1 ORDER BY timestamp DESC, seq DESC LIMIT $2`,
            [workflowName, limit]
        );
        return result.rows.map(r => this.mapRow(r));
    }

    async findByStepName(stepName: string, limit = 100): Promise<WorkflowLogEntry[]> {
        await this.initialize();
        const result = await this.pool.query(
            `SELECT * FROM workflow_logs WHERE step_name = $1 ORDER BY timestamp DESC, seq DESC LIMIT $2`,
            [stepName, limit]
        );
        return result.rows.map(r => this.mapRow(r));
    }

    async deleteOlderThan(cutoff: Date, batchSize = 1000): Promise<number> {
        await this.initialize();
        let totalDeleted = 0;
        while (true) {
            const result = await this.pool.query(
                `DELETE FROM workflow_logs
                 WHERE id IN (
                     SELECT id FROM workflow_logs
                     WHERE timestamp < $1
                     ORDER BY timestamp
                     LIMIT $2
                 )`,
                [cutoff, batchSize]
            );
            const deleted = result.rowCount ?? 0;
            totalDeleted += deleted;
            if (deleted < batchSize) break;
        }
        return totalDeleted;
    }
}
