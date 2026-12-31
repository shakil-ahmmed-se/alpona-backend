import {
  BadGatewayException,
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import { DatabaseService } from '../../db/database.service';
import { EventsService } from '../events/events.service';
import {
  assertCan,
  type AuthContext,
  type Permission,
} from '../auth/auth.types';
import { MetaGraphService } from './meta-graph.service';
import { normalizeMetaPayload } from './meta-webhook.normalize';
import {
  getMetaSocialConfig,
  getSocialChannelConnections,
  getWebhookMissingEnv,
  isMetaConnectedChannel,
  type MetaSocialConfig,
  type SocialChannel,
  type SocialConversationStatus,
} from './social-inbox.config';
import type {
  AddNoteDto,
  CreateCannedReplyDto,
  CreateConversationDto,
  ListConversationsQueryDto,
  ReplyDto,
  SearchProductsQueryDto,
  UpdateCannedReplyDto,
  UpdateConversationDto,
} from './dto/social-inbox.dto';

type Row = Record<string, any>;

function toIso(value: unknown, fallback = new Date()): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string' || typeof value === 'number') {
    const date = new Date(value);
    if (!Number.isNaN(date.getTime())) return date.toISOString();
  }
  return fallback.toISOString();
}

function truncate(text: string, max: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

function jsonStringArray(value: unknown): string[] {
  if (Array.isArray(value))
    return value.filter((v): v is string => typeof v === 'string');
  if (typeof value === 'string') {
    try {
      const parsed: unknown = JSON.parse(value);
      if (Array.isArray(parsed))
        return parsed.filter((v): v is string => typeof v === 'string');
    } catch {
      return [];
    }
  }
  return [];
}

function mapAccount(row: Row) {
  return {
    id: row.id as string,
    provider: row.provider as string,
    platform: row.platform as string,
    name: row.name as string,
    externalId: row.external_id as string,
    username: (row.username as string | null) ?? null,
    status: row.status as string,
    tokenSource: row.token_source as string,
    connectedAt: toIso(row.connected_at),
    updatedAt: toIso(row.updated_at),
  };
}

function isAwaitingReply(row: Row): boolean {
  if (row.status === 'RESOLVED') return false;
  if (!row.last_reply_at || !row.last_message_at) return true;
  return (
    new Date(row.last_message_at).getTime() >
    new Date(row.last_reply_at).getTime()
  );
}

function mapConversation(row: Row) {
  const awaitingReply =
    row.awaiting_reply !== undefined && row.awaiting_reply !== null
      ? Boolean(row.awaiting_reply)
      : isAwaitingReply(row);
  return {
    id: row.id as string,
    channel: row.channel as SocialChannel,
    customerName: row.customer_name as string,
    subject: row.subject as string,
    message: row.message as string,
    postUrl: (row.post_url as string | null) ?? null,
    status: row.status as SocialConversationStatus,
    assignedTo: (row.assigned_to as string | null) ?? null,
    assignedToName: (row.assignee_name as string | null) ?? null,
    accountId: (row.account_id as string | null) ?? null,
    accountName: (row.account_name as string | null) ?? null,
    externalThreadId: (row.external_thread_id as string | null) ?? null,
    externalUserId: (row.external_user_id as string | null) ?? null,
    customerHandle: (row.customer_handle as string | null) ?? null,
    source: (row.source as string | null) ?? 'MANUAL',
    lastMessageAt: row.last_message_at ? toIso(row.last_message_at) : null,
    lastMessagePreview: (row.last_message_preview as string | null) ?? null,
    lastReplyAt: row.last_reply_at ? toIso(row.last_reply_at) : null,
    awaitingReply,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

function mapCannedReply(row: Row) {
  return {
    id: row.id as string,
    title: row.title as string,
    body: row.body as string,
    createdBy: (row.created_by as string | null) ?? null,
    createdByName: (row.created_by_name as string | null) ?? null,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

function mapMessage(row: Row) {
  return {
    id: row.id as string,
    conversationId: row.conversation_id as string,
    direction: row.direction as 'INBOUND' | 'OUTBOUND',
    senderName: (row.sender_name as string | null) ?? null,
    senderExternalId: (row.sender_external_id as string | null) ?? null,
    body: (row.body as string | null) ?? '',
    attachmentUrl: (row.attachment_url as string | null) ?? null,
    externalId: (row.external_id as string | null) ?? null,
    providerMessageId: (row.provider_message_id as string | null) ?? null,
    status: row.status as string,
    errorMessage: (row.error_message as string | null) ?? null,
    authorId: (row.author_id as string | null) ?? null,
    authorName: (row.author_name as string | null) ?? null,
    createdAt: toIso(row.created_at),
  };
}

function mapNote(row: Row) {
  return {
    id: row.id as string,
    conversationId: row.conversation_id as string,
    authorId: row.author_id as string,
    authorName: (row.author_name as string | null) ?? null,
    note: row.note as string,
    createdAt: toIso(row.created_at),
  };
}

function formatTaka(poisha: number): string {
  const taka = Math.round(poisha / 100);
  return `৳${taka.toLocaleString('en-US')}`;
}

function socialListingBaseUrl(): string {
  const raw =
    process.env.FRONTEND_URL ||
    process.env.FRONTEND_ORIGIN ||
    'http://localhost:3000';
  return raw.split(',')[0].trim().replace(/\/+$/, '');
}

@Injectable()
export class SocialInboxService {
  private readonly logger = new Logger(SocialInboxService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly events: EventsService,
    private readonly metaGraph: MetaGraphService,
  ) {}

  private assert(auth: AuthContext, permission: Permission): void {
    assertCan(auth, permission);
  }

  /* ------------------------------ status ------------------------------ */

  getStatus() {
    const config = getMetaSocialConfig();
    const channels = getSocialChannelConnections(config);
    const webhookMissing = getWebhookMissingEnv(config);
    return {
      metaConfigured: channels.some((channel) => channel.configured),
      webhookConfigured: webhookMissing.length === 0,
      mockMode: false,
      channels,
      webhookMissing,
    };
  }

  /* ------------------------------ accounts ---------------------------- */

  private async upsertEnvAccount(input: {
    platform: 'FACEBOOK_PAGE' | 'INSTAGRAM' | 'WHATSAPP';
    externalId: string;
    name: string;
    username: string | null;
  }): Promise<Row> {
    const row = await this.db.one(
      `INSERT INTO social_accounts
         (id, provider, platform, name, external_id, username, status, token_source, connected_at, updated_at)
       VALUES ($1, 'META', $2, $3, $4, $5, 'CONNECTED', 'ENV', NOW(), NOW())
       ON CONFLICT (provider, platform, external_id)
       DO UPDATE SET name = EXCLUDED.name,
                     username = EXCLUDED.username,
                     status = 'CONNECTED',
                     updated_at = NOW()
       RETURNING *`,
      [
        `sacc-${randomUUID().slice(0, 8)}`,
        input.platform,
        input.name,
        input.externalId,
        input.username,
      ],
    );
    return row!;
  }

  private configuredAccountDescriptors(config: MetaSocialConfig) {
    const descriptors: Array<{
      platform: 'FACEBOOK_PAGE' | 'INSTAGRAM' | 'WHATSAPP';
      externalId: string;
      name: string;
      username: string | null;
    }> = [];
    if (config.pageId && config.pageAccessToken) {
      descriptors.push({
        platform: 'FACEBOOK_PAGE',
        externalId: config.pageId,
        name: config.pageName || `Facebook Page ${config.pageId}`,
        username: null,
      });
    }
    if (config.igBusinessAccountId && config.igAccessToken) {
      descriptors.push({
        platform: 'INSTAGRAM',
        externalId: config.igBusinessAccountId,
        name: config.igUsername || `Instagram ${config.igBusinessAccountId}`,
        username: config.igUsername || null,
      });
    }
    if (config.whatsappPhoneNumberId && config.whatsappAccessToken) {
      descriptors.push({
        platform: 'WHATSAPP',
        externalId: config.whatsappPhoneNumberId,
        name:
          config.whatsappDisplayName ||
          `WhatsApp ${config.whatsappPhoneNumberId}`,
        username: null,
      });
    }
    return descriptors;
  }

  async syncAccountsFromEnv(): Promise<Row[]> {
    const config = getMetaSocialConfig();
    const descriptors = this.configuredAccountDescriptors(config);
    for (const descriptor of descriptors) {
      await this.upsertEnvAccount(descriptor);
    }
    const activeKeys = descriptors.map((d) => `${d.platform}:${d.externalId}`);
    await this.db.query(
      `UPDATE social_accounts
          SET status = 'DISCONNECTED', updated_at = NOW()
        WHERE provider = 'META'
          AND token_source = 'ENV'
          AND NOT ((platform || ':' || external_id) = ANY($1::text[]))`,
      [activeKeys],
    );
    return this.db.rows(
      'SELECT * FROM social_accounts ORDER BY platform, name, external_id',
    );
  }

  private async ensureAccountForPlatform(
    platform: 'FACEBOOK_PAGE' | 'INSTAGRAM' | 'WHATSAPP',
    config: MetaSocialConfig,
  ): Promise<Row | null> {
    const descriptor = this.configuredAccountDescriptors(config).find(
      (item) => item.platform === platform,
    );
    if (!descriptor) return null;
    return this.upsertEnvAccount(descriptor);
  }

  async listAccounts(auth: AuthContext) {
    this.assert(auth, 'contact:read');
    const rows = await this.syncAccountsFromEnv();
    return rows.map(mapAccount);
  }

  async syncAccounts(auth: AuthContext) {
    this.assert(auth, 'social:manage');
    const rows = await this.syncAccountsFromEnv();
    this.events.emit('social:updated', { action: 'accounts_synced' });
    return {
      accounts: rows.map(mapAccount),
      status: this.getStatus(),
    };
  }

  /* --------------------------- conversations -------------------------- */

  private conversationSelectSql(): string {
    return `SELECT c.*, u.name AS assignee_name, a.name AS account_name,
                   (c.status <> 'RESOLVED'
                     AND (c.last_reply_at IS NULL
                       OR c.last_message_at IS NULL
                       OR c.last_message_at > c.last_reply_at)) AS awaiting_reply
              FROM social_conversations c
              LEFT JOIN users u ON u.id = c.assigned_to
              LEFT JOIN social_accounts a ON a.id = c.account_id`;
  }

  private async fetchConversationRow(id: string): Promise<Row> {
    const row = await this.db.one(
      `${this.conversationSelectSql()} WHERE c.id = $1`,
      [id],
    );
    if (!row) throw new NotFoundException('Conversation not found');
    return row;
  }

  async listConversations(
    auth: AuthContext,
    filters: ListConversationsQueryDto,
  ) {
    this.assert(auth, 'contact:read');
    const channel = filters.channel || null;
    const status = filters.status || null;
    const assignedRaw = filters.assignedTo?.trim() || null;
    const assignedTo =
      assignedRaw && assignedRaw.toUpperCase() === 'ME'
        ? auth.userId
        : assignedRaw;
    const query = filters.query?.trim() || null;
    const awaitingOnly = filters.awaitingReply === true;

    const rows = await this.db.rows(
      `${this.conversationSelectSql()}
        WHERE ($1::text IS NULL OR c.channel = $1)
          AND ($2::text IS NULL OR c.status = $2)
          AND (
            $3::text IS NULL
            OR ($3 = 'UNASSIGNED' AND c.assigned_to IS NULL)
            OR ($3 <> 'UNASSIGNED' AND c.assigned_to = $3)
          )
          AND (
            $4::text IS NULL
            OR c.customer_name ILIKE '%' || $4 || '%'
            OR c.subject ILIKE '%' || $4 || '%'
            OR c.message ILIKE '%' || $4 || '%'
            OR COALESCE(c.last_message_preview, '') ILIKE '%' || $4 || '%'
            OR COALESCE(c.customer_handle, '') ILIKE '%' || $4 || '%'
          )
          AND (
            $5::boolean = FALSE
            OR (c.status <> 'RESOLVED'
              AND (c.last_reply_at IS NULL
                OR c.last_message_at IS NULL
                OR c.last_message_at > c.last_reply_at))
          )
        ORDER BY COALESCE(c.last_message_at, c.updated_at) DESC, c.created_at DESC
        LIMIT 200`,
      [channel, status, assignedTo, query, awaitingOnly],
    );

    const summaryRow = await this.db.one(
      `SELECT COUNT(*)::int AS total,
              COUNT(*) FILTER (WHERE status = 'NEW')::int AS new_count,
              COUNT(*) FILTER (WHERE status = 'IN_PROGRESS')::int AS in_progress,
              COUNT(*) FILTER (WHERE status = 'RESOLVED')::int AS resolved,
              COUNT(*) FILTER (WHERE assigned_to IS NULL)::int AS unassigned,
              COUNT(*) FILTER (
                WHERE status <> 'RESOLVED'
                  AND (last_reply_at IS NULL
                    OR last_message_at IS NULL
                    OR last_message_at > last_reply_at)
              )::int AS awaiting_reply
         FROM social_conversations`,
    );

    const items = rows.map(mapConversation);
    return {
      items,
      total: items.length,
      summary: {
        total: Number(summaryRow?.total ?? 0),
        new: Number(summaryRow?.new_count ?? 0),
        inProgress: Number(summaryRow?.in_progress ?? 0),
        resolved: Number(summaryRow?.resolved ?? 0),
        unassigned: Number(summaryRow?.unassigned ?? 0),
        awaitingReply: Number(summaryRow?.awaiting_reply ?? 0),
      },
    };
  }

  async getConversation(auth: AuthContext, id: string) {
    this.assert(auth, 'contact:read');
    const conversationRow = await this.fetchConversationRow(id);
    const messageRows = await this.db.rows(
      `SELECT m.*, u.name AS author_name
         FROM social_messages m
         LEFT JOIN users u ON u.id = m.author_id
        WHERE m.conversation_id = $1
        ORDER BY m.created_at ASC, m.id ASC`,
      [id],
    );
    const noteRows = await this.db.rows(
      `SELECT n.*, u.name AS author_name
         FROM social_conversation_notes n
         LEFT JOIN users u ON u.id = n.author_id
        WHERE n.conversation_id = $1
        ORDER BY n.created_at ASC, n.id ASC`,
      [id],
    );
    return {
      conversation: mapConversation(conversationRow),
      messages: messageRows.map(mapMessage),
      notes: noteRows.map(mapNote),
    };
  }

  async createConversation(auth: AuthContext, dto: CreateConversationDto) {
    this.assert(auth, 'contact:update');
    const id = `conv-${randomUUID().slice(0, 8)}`;
    const messageId = `smsg-${randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();
    const preview = truncate(dto.message, 180);

    const row = await this.db.one(
      `INSERT INTO social_conversations
         (id, channel, customer_name, subject, message, post_url, status, source,
          last_message_at, last_message_preview, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,'NEW','MANUAL',$7,$8,NOW(),NOW())
       RETURNING *`,
      [
        id,
        dto.channel,
        dto.customerName,
        dto.subject,
        dto.message,
        dto.postUrl || null,
        now,
        preview,
      ],
    );
    await this.db.query(
      `INSERT INTO social_messages
         (id, conversation_id, direction, sender_name, body, status, created_at)
       VALUES ($1,$2,'INBOUND',$3,$4,'RECEIVED',$5)`,
      [messageId, id, dto.customerName, dto.message, now],
    );

    this.events.emit('social:updated', {
      action: 'created',
      conversationId: id,
    });
    const joined = await this.fetchConversationRow(row!.id);
    return mapConversation(joined);
  }

  private async assertValidAssignee(
    auth: AuthContext,
    assigneeId: string,
  ): Promise<void> {
    const target = await this.db.one(
      `SELECT id, name, role, outlet_ids
         FROM users
        WHERE id = $1 AND is_active = TRUE AND role <> 'customer'`,
      [assigneeId],
    );
    if (!target) {
      throw new BadRequestException('Assignee must be an active staff member');
    }
    if (auth.role === 'admin' || target.id === auth.userId) return;
    const targetOutlets = jsonStringArray(target.outlet_ids);
    const sharesScope = targetOutlets.some((outletId) =>
      auth.outletIds.includes(outletId),
    );
    if (!sharesScope) {
      throw new ForbiddenException('Assignee must share one of your outlets');
    }
  }

  async updateConversation(
    auth: AuthContext,
    id: string,
    dto: UpdateConversationDto,
  ) {
    this.assert(auth, 'contact:update');
    const existing = await this.db.one(
      'SELECT id FROM social_conversations WHERE id = $1',
      [id],
    );
    if (!existing) throw new NotFoundException('Conversation not found');

    const hasStatus = dto.status !== undefined;
    const hasAssignee = dto.assignedTo !== undefined;
    if (!hasStatus && !hasAssignee) {
      throw new BadRequestException(
        'Provide status and/or assignedTo to update',
      );
    }

    let nextAssignee: string | null | undefined;
    if (hasAssignee) {
      this.assert(auth, 'contact:assign');
      const raw =
        typeof dto.assignedTo === 'string' ? dto.assignedTo.trim() : '';
      if (!raw) {
        nextAssignee = null;
      } else {
        await this.assertValidAssignee(auth, raw);
        nextAssignee = raw;
      }
    }

    const sets: string[] = [];
    const params: unknown[] = [];
    let i = 1;
    if (hasStatus) {
      sets.push(`status = $${i++}`);
      params.push(dto.status);
    }
    if (hasAssignee) {
      sets.push(`assigned_to = $${i++}`);
      params.push(nextAssignee ?? null);
    }
    sets.push('updated_at = NOW()');
    params.push(id);
    await this.db.query(
      `UPDATE social_conversations SET ${sets.join(', ')} WHERE id = $${i}`,
      params,
    );

    this.events.emit('social:updated', {
      action: 'updated',
      conversationId: id,
    });
    return mapConversation(await this.fetchConversationRow(id));
  }

  async addNote(auth: AuthContext, id: string, dto: AddNoteDto) {
    this.assert(auth, 'contact:update');
    const found = await this.db.one(
      'SELECT id FROM social_conversations WHERE id = $1',
      [id],
    );
    if (!found) throw new NotFoundException('Conversation not found');
    const row = await this.db.one(
      `INSERT INTO social_conversation_notes (id, conversation_id, author_id, note)
       VALUES ($1,$2,$3,$4)
       RETURNING *`,
      [`snote-${randomUUID().slice(0, 8)}`, id, auth.userId, dto.note],
    );
    const author = await this.db.one('SELECT name FROM users WHERE id = $1', [
      auth.userId,
    ]);
    this.events.emit('social:updated', { action: 'note', conversationId: id });
    return mapNote({ ...row, author_name: author?.name ?? null });
  }

  /* ------------------------- canned reply templates ------------------- */

  private async fetchCannedReplyRow(id: string): Promise<Row> {
    const row = await this.db.one(
      `SELECT t.*, u.name AS created_by_name
         FROM social_canned_replies t
         LEFT JOIN users u ON u.id = t.created_by
        WHERE t.id = $1`,
      [id],
    );
    if (!row) throw new NotFoundException('Template not found');
    return row;
  }

  async listCannedReplies(auth: AuthContext) {
    this.assert(auth, 'contact:read');
    const rows = await this.db.rows(
      `SELECT t.*, u.name AS created_by_name
         FROM social_canned_replies t
         LEFT JOIN users u ON u.id = t.created_by
        ORDER BY lower(t.title), t.created_at, t.id`,
    );
    return rows.map(mapCannedReply);
  }

  async createCannedReply(auth: AuthContext, dto: CreateCannedReplyDto) {
    this.assert(auth, 'contact:update');
    const title = dto.title.trim();
    const body = dto.body.trim();
    if (!title || !body) {
      throw new BadRequestException('Template title and message are required');
    }
    const id = `stpl-${randomUUID().slice(0, 8)}`;
    await this.db.query(
      `INSERT INTO social_canned_replies (id, title, body, created_by, created_at, updated_at)
       VALUES ($1, $2, $3, $4, NOW(), NOW())`,
      [id, title, body, auth.userId],
    );
    this.events.emit('social:updated', {
      action: 'template_created',
      templateId: id,
    });
    return mapCannedReply(await this.fetchCannedReplyRow(id));
  }

  async updateCannedReply(
    auth: AuthContext,
    id: string,
    dto: UpdateCannedReplyDto,
  ) {
    this.assert(auth, 'contact:update');
    const existing = await this.db.one(
      'SELECT id FROM social_canned_replies WHERE id = $1',
      [id],
    );
    if (!existing) throw new NotFoundException('Template not found');

    const hasTitle = dto.title !== undefined;
    const hasBody = dto.body !== undefined;
    if (!hasTitle && !hasBody) {
      throw new BadRequestException('Provide title and/or body to update');
    }

    const sets: string[] = [];
    const params: unknown[] = [];
    let i = 1;
    if (hasTitle) {
      const title = (dto.title ?? '').trim();
      if (!title) throw new BadRequestException('Template title is required');
      sets.push(`title = $${i++}`);
      params.push(title);
    }
    if (hasBody) {
      const body = (dto.body ?? '').trim();
      if (!body) throw new BadRequestException('Template message is required');
      sets.push(`body = $${i++}`);
      params.push(body);
    }
    sets.push('updated_at = NOW()');
    params.push(id);
    await this.db.query(
      `UPDATE social_canned_replies SET ${sets.join(', ')} WHERE id = $${i}`,
      params,
    );
    this.events.emit('social:updated', {
      action: 'template_updated',
      templateId: id,
    });
    return mapCannedReply(await this.fetchCannedReplyRow(id));
  }

  async deleteCannedReply(auth: AuthContext, id: string) {
    this.assert(auth, 'contact:update');
    const deleted = await this.db.one(
      'DELETE FROM social_canned_replies WHERE id = $1 RETURNING id',
      [id],
    );
    if (!deleted) throw new NotFoundException('Template not found');
    this.events.emit('social:updated', {
      action: 'template_deleted',
      templateId: id,
    });
    return { deleted: true, id };
  }

  /* ------------------------------ replies ----------------------------- */

  private assertChannelReplyConfigured(channel: SocialChannel): void {
    if (!isMetaConnectedChannel(channel)) {
      throw new BadRequestException(
        'Replies are not supported for this channel yet. Copy the reply and send it on the platform.',
      );
    }
    const connection = getSocialChannelConnections().find(
      (item) => item.channel === channel,
    );
    if (!connection || !connection.configured) {
      const missing = connection?.missing?.join(', ') || 'Meta credentials';
      throw new ServiceUnavailableException(
        `Sending ${connection?.label ?? channel} replies requires Meta configuration. Add ${missing} to the backend environment.`,
      );
    }
  }

  private async insertOutboundMessage(input: {
    conversationId: string;
    body: string;
    status: 'SENT' | 'LOGGED' | 'FAILED';
    providerMessageId?: string | null;
    errorMessage?: string | null;
    authorId: string;
  }): Promise<Row> {
    const row = await this.db.one(
      `INSERT INTO social_messages
         (id, conversation_id, direction, sender_name, body, provider_message_id, status, error_message, author_id, created_at)
       VALUES ($1,$2,'OUTBOUND',NULL,$3,$4,$5,$6,$7,NOW())
       RETURNING *`,
      [
        `smsg-${randomUUID().slice(0, 8)}`,
        input.conversationId,
        input.body,
        input.providerMessageId ?? null,
        input.status,
        input.errorMessage ?? null,
        input.authorId,
      ],
    );
    const author = await this.db.one('SELECT name FROM users WHERE id = $1', [
      input.authorId,
    ]);
    return { ...row, author_name: author?.name ?? null };
  }

  private async markConversationReplied(
    conversationId: string,
    body: string,
  ): Promise<void> {
    await this.db.query(
      `UPDATE social_conversations
          SET status = CASE WHEN status IN ('NEW', 'RESOLVED') THEN 'IN_PROGRESS' ELSE status END,
              last_reply_at = NOW(),
              last_message_at = NOW(),
              last_message_preview = $2,
              updated_at = NOW()
        WHERE id = $1`,
      [conversationId, truncate(body, 180)],
    );
  }

  private async prepareMetaReplyTarget(conversation: Row): Promise<{
    channel: SocialChannel;
    recipientExternalId: string;
    replyToCommentId?: string;
  }> {
    const channel = conversation.channel as SocialChannel;
    this.assertChannelReplyConfigured(channel);
    let recipientExternalId = String(
      conversation.external_user_id || conversation.external_thread_id || '',
    );
    let replyToCommentId: string | undefined;
    if (channel === 'FACEBOOK_COMMENT' || channel === 'INSTAGRAM_COMMENT') {
      const inbound = await this.db.one(
        `SELECT external_id FROM social_messages
          WHERE conversation_id = $1 AND direction = 'INBOUND' AND external_id IS NOT NULL
          ORDER BY created_at DESC, id DESC LIMIT 1`,
        [conversation.id],
      );
      if (!inbound?.external_id) {
        throw new BadRequestException(
          'Cannot reply to this comment because the original comment id is missing.',
        );
      }
      replyToCommentId = String(inbound.external_id);
      recipientExternalId = replyToCommentId;
    } else if (!recipientExternalId) {
      throw new BadRequestException(
        'Cannot reply because the customer recipient id is missing.',
      );
    }
    return { channel, recipientExternalId, replyToCommentId };
  }

  async reply(auth: AuthContext, id: string, dto: ReplyDto) {
    this.assert(auth, 'contact:update');
    const conversation = await this.fetchConversationRow(id);
    const isExternal =
      conversation.source === 'META_WEBHOOK' &&
      Boolean(conversation.external_thread_id);

    if (!isExternal || dto.deliveryMode === 'LOG_ONLY') {
      // Manual / logged conversations (or an explicit LOG_ONLY request when a
      // webhook channel is not reply-capable) have no platform send: record the
      // reply as manually delivered so staff keep a complete history.
      const message = await this.insertOutboundMessage({
        conversationId: id,
        body: dto.message,
        status: 'LOGGED',
        authorId: auth.userId,
      });
      await this.markConversationReplied(id, dto.message);
      this.events.emit('social:updated', {
        action: 'replied',
        conversationId: id,
      });
      return {
        delivery: 'manual' as const,
        message: mapMessage(message),
        conversation: mapConversation(await this.fetchConversationRow(id)),
      };
    }

    const target = await this.prepareMetaReplyTarget(conversation);
    let sendResult: { providerMessageId: string };
    try {
      sendResult = await this.metaGraph.sendReply({
        ...target,
        message: dto.message,
      });
    } catch (error) {
      const detail =
        error instanceof Error ? error.message : 'Unknown Meta delivery error';
      const failed = await this.insertOutboundMessage({
        conversationId: id,
        body: dto.message,
        status: 'FAILED',
        errorMessage: truncate(detail, 500),
        authorId: auth.userId,
      });
      this.events.emit('social:updated', {
        action: 'reply_failed',
        conversationId: id,
      });
      this.logger.warn(`Social reply failed for conversation ${id}: ${detail}`);
      throw new BadGatewayException({
        message: detail,
        failedMessageId: failed.id,
      });
    }

    const message = await this.insertOutboundMessage({
      conversationId: id,
      body: dto.message,
      status: 'SENT',
      providerMessageId: sendResult.providerMessageId || null,
      authorId: auth.userId,
    });
    await this.markConversationReplied(id, dto.message);
    this.events.emit('social:updated', {
      action: 'replied',
      conversationId: id,
    });
    return {
      delivery: 'meta' as const,
      message: mapMessage(message),
      conversation: mapConversation(await this.fetchConversationRow(id)),
    };
  }

  async retryMessage(auth: AuthContext, id: string, messageId: string) {
    this.assert(auth, 'contact:update');
    const conversation = await this.fetchConversationRow(id);
    const existing = await this.db.one(
      `SELECT * FROM social_messages WHERE id = $1 AND conversation_id = $2`,
      [messageId, id],
    );
    if (!existing) throw new NotFoundException('Message not found');
    if (existing.direction !== 'OUTBOUND') {
      throw new BadRequestException('Only outbound messages can be retried');
    }
    if (existing.status !== 'FAILED') {
      throw new BadRequestException('Only failed messages can be retried');
    }

    const target = await this.prepareMetaReplyTarget(conversation);
    let sendResult: { providerMessageId: string };
    try {
      sendResult = await this.metaGraph.sendReply({
        ...target,
        message: String(existing.body ?? ''),
      });
    } catch (error) {
      const detail =
        error instanceof Error ? error.message : 'Unknown Meta delivery error';
      await this.db.query(
        `UPDATE social_messages SET error_message = $2 WHERE id = $1`,
        [messageId, truncate(detail, 500)],
      );
      this.events.emit('social:updated', {
        action: 'reply_retry_failed',
        conversationId: id,
      });
      this.logger.warn(
        `Social reply retry failed for conversation ${id}: ${detail}`,
      );
      throw new BadGatewayException({
        message: detail,
        failedMessageId: messageId,
      });
    }

    const updated = await this.db.one(
      `UPDATE social_messages
          SET status = 'SENT', provider_message_id = $2, error_message = NULL
        WHERE id = $1
        RETURNING *`,
      [messageId, sendResult.providerMessageId || null],
    );
    const author = updated?.author_id
      ? await this.db.one('SELECT name FROM users WHERE id = $1', [
          updated.author_id,
        ])
      : null;
    await this.markConversationReplied(id, String(existing.body ?? ''));
    this.events.emit('social:updated', {
      action: 'reply_retried',
      conversationId: id,
    });
    return {
      delivery: 'meta' as const,
      message: mapMessage({ ...updated, author_name: author?.name ?? null }),
      conversation: mapConversation(await this.fetchConversationRow(id)),
    };
  }

  /* --------------------------- social selling -------------------------- */

  async searchProducts(auth: AuthContext, dto: SearchProductsQueryDto) {
    this.assert(auth, 'contact:read');
    const locale = dto.locale === 'bn' ? 'bn' : 'en';
    const limit = Math.min(20, Math.max(1, dto.limit ?? 6));
    const escaped = dto.query.replace(/[\\%_]/g, '\\$&');
    const pattern = `%${escaped}%`;

    const rows = await this.db.rows(
      `SELECT p.id AS product_id, p.slug, p.name_en, p.name_bn, p.base_price_poisha,
              p.sale_price_poisha, p.images, p.brand, p.fabric,
              v.id AS variant_id, v.sku, v.color, v.size,
              v.price_poisha, v.sale_price_poisha AS variant_sale_price, v.image_url,
              COALESCE(
                (SELECT json_agg(json_build_object('outletId', i.outlet_id, 'available', GREATEST(i.on_hand - i.reserved, 0)) ORDER BY i.outlet_id)
                   FROM inventory i
                  WHERE i.variant_id = v.id),
                '[]'::json
              ) AS stock
         FROM products p
         JOIN product_variants v ON v.product_id = p.id
        WHERE p.is_active = TRUE
          AND (
            p.name_en ILIKE $1 ESCAPE '\\'
            OR p.name_bn ILIKE $1 ESCAPE '\\'
            OR p.slug ILIKE $1 ESCAPE '\\'
            OR v.sku ILIKE $1 ESCAPE '\\'
            OR COALESCE(p.brand, '') ILIKE $1 ESCAPE '\\'
            OR COALESCE(p.fabric, '') ILIKE $1 ESCAPE '\\'
            OR EXISTS (
              SELECT 1 FROM jsonb_array_elements_text(p.tags) t
               WHERE t ILIKE $1 ESCAPE '\\'
            )
          )
        ORDER BY p.created_at DESC, p.id, v.sku
        LIMIT 160`,
      [pattern],
    );

    const baseUrl = socialListingBaseUrl();
    const grouped = new Map<string, Row>();
    for (const row of rows) {
      const productId = String(row.product_id);
      if (!grouped.has(productId)) grouped.set(productId, row);
    }

    const items = Array.from(grouped.values())
      .slice(0, limit)
      .map((product) => {
        const productRows = rows.filter(
          (row) => String(row.product_id) === String(product.product_id),
        );
        const images = jsonStringArray(product.images);
        const variants = productRows.map((row) => {
          const stockRaw = Array.isArray(row.stock)
            ? (row.stock as Array<{ outletId?: string; available?: number }>)
            : [];
          const availableByOutlet: Record<string, number> = {};
          let totalAvailable = 0;
          for (const entry of stockRaw) {
            if (!entry?.outletId) continue;
            const available = Math.max(0, Number(entry.available) || 0);
            availableByOutlet[String(entry.outletId)] = available;
            totalAvailable += available;
          }
          return {
            id: String(row.variant_id),
            sku: String(row.sku),
            color: String(row.color ?? ''),
            size: String(row.size ?? ''),
            pricePoisha: Number(
              row.variant_sale_price ?? row.price_poisha ?? 0,
            ),
            availableByOutlet,
            totalAvailable,
          };
        });
        const productId = String(product.product_id);
        const slug = String(product.slug);
        const nameEn = String(product.name_en);
        const nameBn = String(product.name_bn || product.name_en);
        const displayName = locale === 'bn' ? nameBn : nameEn;
        const pricePoisha = Number(
          product.sale_price_poisha ?? product.base_price_poisha ?? 0,
        );
        const sizes = Array.from(
          new Set(variants.map((v) => v.size).filter(Boolean)),
        );
        const colors = Array.from(
          new Set(variants.map((v) => v.color).filter(Boolean)),
        );
        const totalAvailable = variants.reduce(
          (sum, variant) => sum + variant.totalAvailable,
          0,
        );
        const productUrl = `${baseUrl}/products/${slug}`;
        const suggestedReply =
          locale === 'bn'
            ? totalAvailable > 0
              ? `জি, ${displayName} স্টকে আছে${sizes.length ? ` (সাইজ: ${sizes.join(', ')})` : ''}। দাম ${formatTaka(pricePoisha)}। অর্ডার করতে ভিজিট করুন: ${productUrl}`
              : `${displayName} এই মুহূর্তে স্টকে নেই। অন্য পণ্য দেখতে ভিজিট করুন: ${productUrl}`
            : totalAvailable > 0
              ? `Yes! ${displayName} is available${sizes.length ? ` in ${sizes.join(', ')}` : ''}. Price: ${formatTaka(pricePoisha)}. Order here: ${productUrl}`
              : `Thanks for asking about ${displayName}. It is currently out of stock. You can browse other products here: ${productUrl}`;

        return {
          id: productId,
          slug,
          nameEn,
          nameBn,
          pricePoisha,
          brand: (product.brand as string | null) ?? null,
          fabric: (product.fabric as string | null) ?? null,
          imageUrl: images[0] ?? (product.image_url as string | null) ?? null,
          productUrl,
          totalAvailable,
          sizes,
          colors,
          variants,
          suggestedReply,
        };
      });

    return items;
  }

  /* ------------------------------ webhooks ----------------------------- */

  private async ensureWebhookAccount(
    platform: 'FACEBOOK_PAGE' | 'INSTAGRAM' | 'WHATSAPP',
    config: MetaSocialConfig,
  ): Promise<string | null> {
    try {
      const account = await this.ensureAccountForPlatform(platform, config);
      return account ? String(account.id) : null;
    } catch (error) {
      this.logger.warn(
        `Unable to sync social account for ${platform}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return null;
    }
  }

  private async upsertInboundConversation(
    event: ReturnType<typeof normalizeMetaPayload>['events'][number],
    accountId: string | null,
  ): Promise<{ conversationId: string; created: boolean }> {
    const existing = await this.db.one(
      `SELECT id FROM social_conversations
        WHERE channel = $1 AND external_thread_id = $2
        LIMIT 1`,
      [event.channel, event.threadId],
    );
    const preview = truncate(event.message, 180);
    if (existing) {
      await this.db.query(
        `UPDATE social_conversations
            SET updated_at = NOW(),
                last_message_at = $2,
                last_message_preview = $3,
                customer_name = CASE WHEN customer_name = '' THEN $4 ELSE customer_name END,
                customer_handle = COALESCE(customer_handle, $5),
                external_user_id = COALESCE(external_user_id, $6),
                post_url = COALESCE(post_url, $7),
                account_id = COALESCE(account_id, $8),
                status = CASE WHEN status = 'RESOLVED' THEN 'NEW' ELSE status END
          WHERE id = $1`,
        [
          existing.id,
          event.timestamp,
          preview,
          event.userName,
          event.userHandle,
          event.userId,
          event.postUrl,
          accountId,
        ],
      );
      return { conversationId: String(existing.id), created: false };
    }

    const id = `conv-${randomUUID().slice(0, 8)}`;
    await this.db.query(
      `INSERT INTO social_conversations
         (id, channel, customer_name, subject, message, post_url, status, account_id,
          external_thread_id, external_user_id, customer_handle, source,
          last_message_at, last_message_preview, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,'NEW',$7,$8,$9,$10,'META_WEBHOOK',$11,$12,NOW(),NOW())`,
      [
        id,
        event.channel,
        event.userName,
        event.subject,
        event.message,
        event.postUrl,
        accountId,
        event.threadId,
        event.userId,
        event.userHandle,
        event.timestamp,
        preview,
      ],
    );
    return { conversationId: id, created: true };
  }

  async handleMetaWebhook(payload: unknown) {
    const config = getMetaSocialConfig();
    const normalized = normalizeMetaPayload(payload, {
      pageId: config.pageId || undefined,
      igAccountId: config.igBusinessAccountId || undefined,
      waBusinessId: config.whatsappBusinessAccountId || undefined,
    });

    for (const skipped of normalized.ignored) {
      this.logger.debug(`Ignored Meta webhook event: ${skipped.reason}`);
    }

    let processed = 0;
    let duplicates = 0;
    let failed = 0;
    const touchedConversations = new Set<string>();

    for (const event of normalized.events) {
      const eventRowId = `sev-${randomUUID().slice(0, 12)}`;
      const dedupeKey = event.externalId
        ? `${event.eventType}:${event.externalId}`
        : null;
      try {
        const inserted = await this.db.one(
          `INSERT INTO social_events (id, provider, event_type, external_id, payload, status, created_at)
           VALUES ($1, 'META', $2, $3, $4::jsonb, 'PROCESSING', NOW())
           ON CONFLICT DO NOTHING
           RETURNING id`,
          [
            eventRowId,
            event.eventType,
            dedupeKey,
            JSON.stringify(event.raw ?? {}),
          ],
        );
        if (!inserted) {
          duplicates += 1;
          continue;
        }

        const accountId = await this.ensureWebhookAccount(
          event.accountPlatform,
          config,
        );
        const { conversationId, created } =
          await this.upsertInboundConversation(event, accountId);

        const messageRow = await this.db.one(
          `INSERT INTO social_messages
             (id, conversation_id, direction, sender_name, sender_external_id, body,
              attachment_url, external_id, status, created_at)
           VALUES ($1,$2,'INBOUND',$3,$4,$5,$6,$7,'RECEIVED',$8)
           ON CONFLICT DO NOTHING
           RETURNING id`,
          [
            `smsg-${randomUUID().slice(0, 10)}`,
            conversationId,
            event.userName,
            event.userId,
            event.message,
            event.attachmentUrl,
            event.externalId,
            event.timestamp,
          ],
        );

        await this.db.query(
          `UPDATE social_events
              SET status = $2, account_id = $3, conversation_id = $4
            WHERE id = $1`,
          [
            eventRowId,
            messageRow ? 'PROCESSED' : 'IGNORED',
            accountId,
            conversationId,
          ],
        );

        if (messageRow) {
          processed += 1;
          touchedConversations.add(conversationId);
          if (!created) {
            this.events.emit('social:updated', {
              action: 'inbound_message',
              conversationId,
              channel: event.channel,
            });
          }
        } else {
          duplicates += 1;
        }
      } catch (error) {
        failed += 1;
        const detail = error instanceof Error ? error.message : String(error);
        this.logger.error(`Meta webhook event failed: ${detail}`);
        await this.db
          .query(
            `UPDATE social_events SET status = 'FAILED', error = $2 WHERE id = $1`,
            [eventRowId, truncate(detail, 500)],
          )
          .catch(() => undefined);
      }
    }

    if (touchedConversations.size > 1) {
      for (const conversationId of touchedConversations) {
        this.events.emit('social:updated', { conversationId });
      }
    } else if (touchedConversations.size === 1) {
      this.events.emit('social:updated', {
        conversationId: Array.from(touchedConversations)[0],
      });
    }

    return {
      received: true,
      receivedEvents: normalized.events.length,
      processed,
      duplicates,
      failed,
      ignored: normalized.ignored.length,
    };
  }
}
