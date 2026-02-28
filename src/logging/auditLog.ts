import { mkdir, readFile, appendFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import {
  parseAuditRecord,
  type AuditRecord
} from '../core/schemas.js';

export interface AuditLog {
  append(record: AuditRecord): Promise<void>;
  readLast(count: number): Promise<AuditRecord[]>;
}

export interface FileAuditLogOptions {
  path: string;
}

export class FileAuditLog implements AuditLog {
  constructor(private readonly options: FileAuditLogOptions) {}

  async append(record: AuditRecord): Promise<void> {
    const parsed = parseAuditRecord(record);
    await mkdir(dirname(this.options.path), { recursive: true });
    await appendFile(this.options.path, `${JSON.stringify(parsed)}\n`, 'utf8');
  }

  async readLast(count: number): Promise<AuditRecord[]> {
    try {
      const raw = await readFile(this.options.path, 'utf8');
      const lines = raw
        .trim()
        .split('\n')
        .filter(Boolean)
        .slice(-count);
      return lines.map((line) => parseAuditRecord(JSON.parse(line)));
    } catch {
      return [];
    }
  }
}
