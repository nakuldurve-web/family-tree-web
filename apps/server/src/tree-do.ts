import { DurableObject } from 'cloudflare:workers';
import type { Env } from './env';

export class TreeDO extends DurableObject<Env> {
  async ping(): Promise<number> {
    const sql = this.ctx.storage.sql;
    sql.exec('CREATE TABLE IF NOT EXISTS probe (n INTEGER)');
    sql.exec('INSERT INTO probe VALUES (1)');
    return sql.exec<{ c: number }>('SELECT count(*) AS c FROM probe').one().c;
  }
}
