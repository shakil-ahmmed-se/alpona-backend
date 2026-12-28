import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import { normalizeBdPhone } from '../../common/utils/phone.util';
import { DatabaseService, type Executor } from '../../db/database.service';
import { EventsService } from '../events/events.service';
import {
  CONTACT_MESSAGE_STATUSES,
  type ContactMessageStatus,
} from '../../db/database.types';
import { jsonArray, mapContactMessage, num, toIso } from '../../db/mappers';
import { assertCan, type AuthContext } from '../auth/auth.types';
import type {
  AssignContactMessageDto,
  ListContactMessagesQueryDto,
  SubmitContactMessageDto,
  UpdateContactNotesDto,
} from './dto/contact-message.dto';

/** Identical submissions from the same email inside this window are treated as duplicates. */
const DUPLICATE_WINDOW_MINUTES = 5;
const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 100;

const CONTACT_SELECT = `
  SELECT m.*, o.name_en AS branch_name_en, o.name_bn AS branch_name_bn,
         u.name AS assigned_to_name
  FROM contact_messages m
  LEFT JOIN outlets o ON o.id = m.branch_id
  LEFT JOIN users u ON u.id = m.assigned_to
`;

interface BuiltFilters {
  where: string;
  params: unknown[];
}

export interface ContactAssignee {
  id: string;
  name: string;
  email: string;
  role: string;
  outletIds: string[];
}

function cleanSingleLine(value: string): string {
  return value
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanMessage(value: string): string {
  return value
    .replace(/\r\n/g, '\n')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .trim();
}

@Injectable()
export class ContactService {
  constructor(
    private readonly db: DatabaseService,
    private readonly events: EventsService,
  ) {}

  /**
   * Public customer submission. Saves the message in Postgres and returns only
   * public-safe acknowledgement fields (never internal notes or assignment).
   */
  async submit(dto: SubmitContactMessageDto) {
    const name = cleanSingleLine(dto.name);
    const email = dto.email.trim().toLowerCase();
    const subject = cleanSingleLine(dto.subject);
    const message = cleanMessage(dto.message);
    if (name.length < 2 || subject.length < 2 || message.length < 10) {
      throw new BadRequestException('Please complete all required fields');
    }
    const phone = normalizeBdPhone(dto.phone);

    let branchId: string | null = null;
    if (dto.branchId) {
      const outlet = await this.db.one<{ id: string }>(
        'SELECT id FROM outlets WHERE id = $1 AND is_active = TRUE',
        [dto.branchId],
      );
      if (!outlet) {
        throw new BadRequestException(
          'Selected branch does not exist or is inactive',
        );
      }
      branchId = outlet.id;
    }

    const id = `msg-${randomUUID()}`;
    const result = await this.db.tx(async (client) => {
      // Serialize identical submissions so double-clicks cannot create two rows.
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
        `contact:${email}`,
      ]);
      const duplicate = await client.query<{ id: string }>(
        `SELECT id FROM contact_messages
         WHERE LOWER(email) = LOWER($1)
           AND message = $2
           AND created_at > NOW() - ($3 || ' minutes')::interval
         LIMIT 1`,
        [email, message, String(DUPLICATE_WINDOW_MINUTES)],
      );
      if (duplicate.rows.length > 0) {
        return { duplicate: true as const };
      }
      const inserted = await client.query(
        `INSERT INTO contact_messages
           (id, name, email, phone, subject, message, branch_id, status, assigned_to, admin_notes, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'NEW', NULL, NULL, NOW(), NOW())
         RETURNING *`,
        [id, name, email, phone, subject, message, branchId],
      );
      return { duplicate: false as const, row: inserted.rows[0] };
    });

    if (result.duplicate) {
      throw new ConflictException(
        'This message was already submitted a moment ago. Please wait a few minutes before sending it again.',
      );
    }

    this.events.emit('contact:created', {
      id: result.row.id as string,
      branchId,
    });

    return {
      id: result.row.id as string,
      status: result.row.status as ContactMessageStatus,
      subject: result.row.subject as string,
      createdAt: toIso(result.row.created_at),
    };
  }

  /** Paginated, filtered inbox scoped to the caller's branch permissions. */
  async list(auth: AuthContext, q: ListContactMessagesQueryDto) {
    assertCan(auth, 'contact:read');

    const status = q.status?.trim().toUpperCase();
    if (
      status &&
      status !== 'ALL' &&
      !CONTACT_MESSAGE_STATUSES.includes(status as ContactMessageStatus)
    ) {
      throw new BadRequestException(
        `status must be one of: ${CONTACT_MESSAGE_STATUSES.join(', ')}`,
      );
    }

    const page = Math.max(1, q.page ?? 1);
    const pageSize = Math.min(
      MAX_PAGE_SIZE,
      Math.max(1, q.pageSize ?? DEFAULT_PAGE_SIZE),
    );

    const scoped = this.buildFilters(auth, q, false);
    const filtered = this.buildFilters(auth, q, true);

    const listParams = [...filtered.params];
    listParams.push(pageSize, (page - 1) * pageSize);
    const limitPlaceholder = `$${listParams.length - 1}`;
    const offsetPlaceholder = `$${listParams.length}`;

    const [rows, countRow, summaryRow] = await Promise.all([
      this.db.rows(
        `${CONTACT_SELECT} ${filtered.where}
         ORDER BY m.created_at DESC, m.id DESC
         LIMIT ${limitPlaceholder} OFFSET ${offsetPlaceholder}`,
        listParams,
      ),
      this.db.one<{ total: number }>(
        `SELECT COUNT(*)::int AS total FROM contact_messages m ${filtered.where}`,
        filtered.params,
      ),
      this.db.one<{
        total: number;
        new_count: number;
        in_progress_count: number;
        resolved_count: number;
        closed_count: number;
      }>(
        `SELECT COUNT(*)::int AS total,
                COUNT(*) FILTER (WHERE m.status = 'NEW')::int AS new_count,
                COUNT(*) FILTER (WHERE m.status = 'IN_PROGRESS')::int AS in_progress_count,
                COUNT(*) FILTER (WHERE m.status = 'RESOLVED')::int AS resolved_count,
                COUNT(*) FILTER (WHERE m.status = 'CLOSED')::int AS closed_count
         FROM contact_messages m ${scoped.where}`,
        scoped.params,
      ),
    ]);

    const total = num(countRow?.total, 0);
    return {
      items: rows.map(mapContactMessage),
      total,
      page,
      pageSize,
      totalPages: total === 0 ? 0 : Math.ceil(total / pageSize),
      summary: {
        total: num(summaryRow?.total, 0),
        new: num(summaryRow?.new_count, 0),
        inProgress: num(summaryRow?.in_progress_count, 0),
        resolved: num(summaryRow?.resolved_count, 0),
        closed: num(summaryRow?.closed_count, 0),
      },
    };
  }

  async getById(auth: AuthContext, id: string) {
    assertCan(auth, 'contact:read');
    const row = await this.findRowOrThrow(id);
    this.assertMessageAccess(auth, row);
    return mapContactMessage(row);
  }

  async updateStatus(
    auth: AuthContext,
    id: string,
    status: ContactMessageStatus,
  ) {
    assertCan(auth, 'contact:update');
    if (!CONTACT_MESSAGE_STATUSES.includes(status)) {
      throw new BadRequestException(
        `status must be one of: ${CONTACT_MESSAGE_STATUSES.join(', ')}`,
      );
    }
    const row = await this.findRowOrThrow(id);
    this.assertMessageAccess(auth, row);

    await this.db.query(
      'UPDATE contact_messages SET status = $1, updated_at = NOW() WHERE id = $2',
      [status, id],
    );
    await this.logAudit(auth, 'contact:status', id, row.branch_id ?? null, {
      from: row.status ?? 'NEW',
      to: status,
    });
    return mapContactMessage(await this.findRowOrThrow(id));
  }

  async assign(auth: AuthContext, id: string, dto: AssignContactMessageDto) {
    assertCan(auth, 'contact:assign');
    const row = await this.findRowOrThrow(id);
    this.assertMessageAccess(auth, row);

    const targetId = dto.assignedTo;
    if (targetId !== null) {
      const userRow = await this.db.one<{
        id: string;
        role: string;
        outlet_ids: unknown;
        is_active: boolean;
      }>(
        "SELECT id, role, outlet_ids, is_active FROM users WHERE id = $1 AND role <> 'customer'",
        [targetId],
      );
      if (!userRow || !userRow.is_active) {
        throw new BadRequestException(
          'Assignee must be an active staff member',
        );
      }
      const assigneeOutlets = jsonArray<string>(userRow.outlet_ids);
      const messageBranch = (row.branch_id as string | null) ?? null;
      if (messageBranch && !assigneeOutlets.includes(messageBranch)) {
        throw new BadRequestException(
          'Assignee does not have access to the branch this message belongs to',
        );
      }
      if (auth.role !== 'admin') {
        const sharesScope =
          assigneeOutlets.length === 0
            ? false
            : assigneeOutlets.some((outletId) =>
                auth.outletIds.includes(outletId),
              );
        if (!sharesScope) {
          throw new BadRequestException(
            'Assignee must belong to your branch scope',
          );
        }
      }
    }

    await this.db.query(
      'UPDATE contact_messages SET assigned_to = $1, updated_at = NOW() WHERE id = $2',
      [targetId, id],
    );
    await this.logAudit(auth, 'contact:assign', id, row.branch_id ?? null, {
      from: row.assigned_to ?? null,
      to: targetId,
    });
    return mapContactMessage(await this.findRowOrThrow(id));
  }

  async updateNotes(auth: AuthContext, id: string, dto: UpdateContactNotesDto) {
    assertCan(auth, 'contact:update');
    const row = await this.findRowOrThrow(id);
    this.assertMessageAccess(auth, row);

    const notes = cleanMessage(dto.adminNotes);
    await this.db.query(
      'UPDATE contact_messages SET admin_notes = $1, updated_at = NOW() WHERE id = $2',
      [notes.length > 0 ? notes : null, id],
    );
    await this.logAudit(auth, 'contact:notes', id, row.branch_id ?? null, {
      length: notes.length,
    });
    return mapContactMessage(await this.findRowOrThrow(id));
  }

  /** Active staff the caller is allowed to assign messages to (for filter/assign UI). */
  async listAssignees(auth: AuthContext): Promise<ContactAssignee[]> {
    assertCan(auth, 'contact:read');
    let rows: Array<Record<string, any>>;
    if (auth.role === 'admin') {
      rows = await this.db.rows(
        "SELECT id, name, email, role, outlet_ids FROM users WHERE is_active = TRUE AND role <> 'customer' ORDER BY name, id",
      );
    } else if (auth.outletIds.length === 0) {
      rows = [];
    } else {
      rows = await this.db.rows(
        `SELECT id, name, email, role, outlet_ids FROM users
         WHERE is_active = TRUE AND role <> 'customer'
           AND EXISTS (
             SELECT 1 FROM jsonb_array_elements_text(outlet_ids) AS scope(outlet_id)
             WHERE scope.outlet_id = ANY($1::text[])
           )
         ORDER BY name, id`,
        [auth.outletIds],
      );
    }
    return rows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      email: String(r.email),
      role: String(r.role),
      outletIds: jsonArray<string>(r.outlet_ids),
    }));
  }

  private buildFilters(
    auth: AuthContext,
    q: ListContactMessagesQueryDto,
    includeStatus: boolean,
  ): BuiltFilters {
    const where: string[] = [];
    const params: unknown[] = [];
    const requestedBranch = q.branchId?.trim();

    if (auth.role !== 'admin') {
      if (requestedBranch && requestedBranch !== 'ALL') {
        if (
          requestedBranch === 'UNASSIGNED' ||
          requestedBranch === 'NONE' ||
          !auth.outletIds.includes(requestedBranch)
        ) {
          throw new ForbiddenException(
            'You can only view contact messages for your assigned branches',
          );
        }
        params.push(requestedBranch);
        where.push(`m.branch_id = $${params.length}`);
      } else if (auth.outletIds.length === 0) {
        // Staff without branches only see messages explicitly assigned to them.
        params.push(auth.userId);
        where.push(`m.assigned_to = $${params.length}`);
      } else {
        params.push(auth.outletIds);
        const branchParam = params.length;
        params.push(auth.userId);
        where.push(
          `(m.branch_id = ANY($${branchParam}::text[]) OR m.assigned_to = $${params.length})`,
        );
      }
    } else if (requestedBranch && requestedBranch !== 'ALL') {
      if (requestedBranch === 'UNASSIGNED' || requestedBranch === 'NONE') {
        where.push('m.branch_id IS NULL');
      } else {
        params.push(requestedBranch);
        where.push(`m.branch_id = $${params.length}`);
      }
    }

    if (includeStatus && q.status && q.status.trim().toUpperCase() !== 'ALL') {
      params.push(q.status.trim().toUpperCase());
      where.push(`m.status = $${params.length}`);
    }

    const assignedTo = q.assignedTo?.trim();
    if (assignedTo) {
      if (assignedTo === 'UNASSIGNED') {
        where.push('m.assigned_to IS NULL');
      } else {
        params.push(assignedTo);
        where.push(`m.assigned_to = $${params.length}`);
      }
    }

    const term = q.query?.trim();
    if (term) {
      const escaped = term.replace(/[\\%_]/g, '\\$&');
      params.push(`%${escaped}%`);
      const n = params.length;
      where.push(
        `(m.name ILIKE $${n} ESCAPE '\\' OR m.email ILIKE $${n} ESCAPE '\\' OR COALESCE(m.phone, '') ILIKE $${n} ESCAPE '\\' OR m.subject ILIKE $${n} ESCAPE '\\')`,
      );
    }

    if (q.from) {
      const from = this.parseDate(q.from, 'from');
      params.push(from.toISOString());
      where.push(`m.created_at >= $${params.length}`);
    }
    if (q.to) {
      const raw = q.to.trim();
      const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(raw);
      const to = this.parseDate(raw, 'to');
      if (dateOnly) {
        to.setUTCDate(to.getUTCDate() + 1);
        params.push(to.toISOString());
        where.push(`m.created_at < $${params.length}`);
      } else {
        params.push(to.toISOString());
        where.push(`m.created_at <= $${params.length}`);
      }
    }

    return {
      where: where.length > 0 ? `WHERE ${where.join(' AND ')}` : '',
      params,
    };
  }

  private parseDate(raw: string, field: string): Date {
    const value = raw.trim();
    const parsed = /^\d{4}-\d{2}-\d{2}$/.test(value)
      ? new Date(`${value}T00:00:00.000Z`)
      : new Date(value);
    if (Number.isNaN(parsed.getTime())) {
      throw new BadRequestException(`${field} must be a valid date`);
    }
    return parsed;
  }

  private async findRowOrThrow(id: string, executor?: Executor) {
    const row = await this.db.one(
      `${CONTACT_SELECT} WHERE m.id = $1`,
      [id],
      executor,
    );
    if (!row) throw new NotFoundException('Contact message not found');
    return row as Record<string, any>;
  }

  /**
   * Branch-level access enforced on the server, independent of the UI. A
   * non-admin may read messages in their branch scope, plus any message
   * explicitly assigned to them (e.g. a global message routed by an admin).
   */
  private assertMessageAccess(
    auth: AuthContext,
    row: Record<string, any>,
  ): void {
    if (auth.role === 'admin') return;
    const branchId = (row.branch_id as string | null) ?? null;
    const inBranchScope = Boolean(
      branchId && auth.outletIds.includes(branchId),
    );
    const assignedToMe = row.assigned_to === auth.userId;
    if (!inBranchScope && !assignedToMe) {
      throw new ForbiddenException(
        'You do not have access to contact messages outside your assigned branch',
      );
    }
  }

  private async logAudit(
    auth: AuthContext,
    action: string,
    messageId: string,
    outletId: string | null,
    details?: Record<string, unknown>,
  ): Promise<void> {
    try {
      await this.db.query(
        `INSERT INTO audit_logs
           (id, actor_id, actor_role, outlet_id, action, resource, resource_id,
            entity_type, entity_id, details, metadata, created_at)
         VALUES ($1, $2, $3, $4, $5, 'contact_message', $6, 'contact_message', $6, $7::jsonb, $7::jsonb, NOW())`,
        [
          `aud-${randomUUID().slice(0, 8)}`,
          auth.userId,
          auth.role,
          outletId,
          action,
          messageId,
          details ? JSON.stringify(details) : null,
        ],
      );
    } catch {
      // Auditing must never block a staff workflow.
    }
  }
}
