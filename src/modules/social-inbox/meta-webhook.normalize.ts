import type { SocialChannel } from './social-inbox.config';

export type MetaAccountPlatform = 'FACEBOOK_PAGE' | 'INSTAGRAM' | 'WHATSAPP';

export interface NormalizedMetaEvent {
  eventType:
    | 'facebook_comment'
    | 'instagram_comment'
    | 'messenger_message'
    | 'instagram_dm'
    | 'whatsapp_message';
  channel: SocialChannel;
  accountPlatform: MetaAccountPlatform;
  /** Stable provider identifier used to deduplicate deliveries. */
  externalId: string | null;
  /** Conversation grouping key (post id for comments, sender id for DMs). */
  threadId: string;
  userId: string;
  userName: string;
  userHandle: string | null;
  message: string;
  attachmentUrl: string | null;
  postUrl: string | null;
  subject: string;
  timestamp: string;
  raw: unknown;
}

export interface NormalizedMetaPayload {
  events: NormalizedMetaEvent[];
  ignored: Array<{ reason: string; raw?: unknown }>;
}

export interface NormalizeMetaOptions {
  pageId?: string;
  igAccountId?: string;
  waBusinessId?: string;
  /** Override "now" in tests. */
  now?: () => Date;
}

function asRecord(value: unknown): Record<string, any> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, any>)
    : {};
}

function toIsoTimestamp(value: unknown, fallback: Date): string {
  if (value === undefined || value === null || value === '')
    return fallback.toISOString();
  const numeric = Number(value);
  const date = Number.isFinite(numeric)
    ? new Date(numeric < 1e12 ? numeric * 1000 : numeric)
    : new Date(String(value));
  return Number.isNaN(date.getTime())
    ? fallback.toISOString()
    : date.toISOString();
}

function threadForComments(
  value: Record<string, any>,
  fallbackId: string,
): string {
  return String(
    value.post_id ?? value.media?.id ?? value.parent_id ?? fallbackId,
  );
}

function firstAttachmentUrl(message: Record<string, any>): string | null {
  const attachments = Array.isArray(message.attachments)
    ? message.attachments
    : [];
  const url = attachments[0]?.payload?.url ?? attachments[0]?.image_url ?? null;
  return typeof url === 'string' && url ? url : null;
}

/**
 * Converts Meta's nested webhook payloads (Facebook Page feed + Messenger,
 * Instagram comments + DMs, WhatsApp Cloud API messages) into a flat list of
 * channel-agnostic inbound events. Pure function so it can be unit tested.
 */
export function normalizeMetaPayload(
  payload: unknown,
  options: NormalizeMetaOptions = {},
): NormalizedMetaPayload {
  const root = asRecord(payload);
  const object = String(root.object ?? '').toLowerCase();
  const entries = Array.isArray(root.entry) ? root.entry : [];
  const fallbackNow = (options.now ?? (() => new Date()))();
  const events: NormalizedMetaEvent[] = [];
  const ignored: Array<{ reason: string; raw?: unknown }> = [];

  if (object === 'page') {
    for (const rawEntry of entries) {
      const entry = asRecord(rawEntry);
      const entryPageId = String(entry.id ?? '');
      const timestamp = toIsoTimestamp(entry.time, fallbackNow);

      for (const rawChange of Array.isArray(entry.changes)
        ? entry.changes
        : []) {
        const change = asRecord(rawChange);
        const value = asRecord(change.value);
        const field = String(change.field ?? '');
        if (field !== 'feed') {
          ignored.push({
            reason: `page_change_${field || 'unknown'}`,
            raw: change,
          });
          continue;
        }
        if (value.item !== 'comment') {
          ignored.push({
            reason: `feed_item_${String(value.item ?? 'unknown')}`,
            raw: value,
          });
          continue;
        }
        if (value.verb !== 'add') {
          ignored.push({
            reason: `feed_verb_${String(value.verb ?? 'unknown')}`,
            raw: value,
          });
          continue;
        }
        const commentId = String(value.comment_id ?? value.id ?? '');
        if (!commentId) {
          ignored.push({ reason: 'facebook_comment_missing_id', raw: value });
          continue;
        }
        const from = asRecord(value.from);
        const senderId = String(from.id ?? '');
        if (
          (senderId && senderId === entryPageId) ||
          (senderId && options.pageId && senderId === options.pageId)
        ) {
          ignored.push({ reason: 'facebook_comment_from_page', raw: value });
          continue;
        }
        const message = String(value.message ?? '').trim();
        const attachmentUrl = null;
        if (!message) {
          ignored.push({ reason: 'facebook_comment_empty', raw: value });
          continue;
        }
        const postId = String(value.post_id ?? '');
        events.push({
          eventType: 'facebook_comment',
          channel: 'FACEBOOK_COMMENT',
          accountPlatform: 'FACEBOOK_PAGE',
          externalId: commentId,
          threadId: threadForComments(value, commentId),
          userId: senderId,
          userName:
            String(from.name ?? '').trim() ||
            `Facebook user ${senderId.slice(-6) || commentId.slice(-6)}`,
          userHandle: null,
          message,
          attachmentUrl,
          postUrl:
            typeof value.permalink_url === 'string' && value.permalink_url
              ? value.permalink_url
              : postId
                ? `https://www.facebook.com/${postId}`
                : null,
          subject: 'Facebook post comment',
          timestamp,
          raw: value,
        });
      }

      for (const rawEvent of Array.isArray(entry.messaging)
        ? entry.messaging
        : []) {
        const event = asRecord(rawEvent);
        if (event.read || event.delivery || event.reaction) {
          ignored.push({ reason: 'messenger_non_message_event', raw: event });
          continue;
        }
        const messageObj = asRecord(event.message);
        if (messageObj.is_echo) {
          ignored.push({ reason: 'messenger_echo', raw: event });
          continue;
        }
        const senderId = String(asRecord(event.sender).id ?? '');
        if (!senderId) {
          ignored.push({ reason: 'messenger_missing_sender', raw: event });
          continue;
        }
        if (
          senderId === entryPageId ||
          (options.pageId && senderId === options.pageId)
        ) {
          ignored.push({ reason: 'messenger_from_page', raw: event });
          continue;
        }
        const attachmentUrl = firstAttachmentUrl(messageObj);
        const body =
          String(messageObj.text ?? '').trim() ||
          (attachmentUrl ? '[Attachment]' : '');
        if (!body) {
          ignored.push({ reason: 'messenger_empty_message', raw: event });
          continue;
        }
        const mid = messageObj.mid ? String(messageObj.mid) : null;
        const senderName =
          String(asRecord(event.sender).name ?? '').trim() ||
          `Messenger user ${senderId.slice(-6)}`;
        events.push({
          eventType: 'messenger_message',
          channel: 'MESSENGER',
          accountPlatform: 'FACEBOOK_PAGE',
          externalId: mid,
          threadId: senderId,
          userId: senderId,
          userName: senderName,
          userHandle: null,
          message: body,
          attachmentUrl,
          postUrl: null,
          subject: 'Messenger conversation',
          timestamp: toIsoTimestamp(event.timestamp ?? entry.time, fallbackNow),
          raw: event,
        });
      }
    }
    return { events, ignored };
  }

  if (object === 'instagram') {
    for (const rawEntry of entries) {
      const entry = asRecord(rawEntry);
      const entryIgId = String(entry.id ?? '');
      const timestamp = toIsoTimestamp(entry.time, fallbackNow);

      for (const rawChange of Array.isArray(entry.changes)
        ? entry.changes
        : []) {
        const change = asRecord(rawChange);
        const value = asRecord(change.value);
        const field = String(change.field ?? '');
        if (field !== 'comments') {
          ignored.push({
            reason: `instagram_change_${field || 'unknown'}`,
            raw: change,
          });
          continue;
        }
        const from = asRecord(value.from);
        const senderId = String(from.id ?? '');
        const username = String(from.username ?? '').trim();
        if (
          (senderId && senderId === entryIgId) ||
          (senderId &&
            options.igAccountId &&
            senderId === options.igAccountId) ||
          (username && options.igAccountId && username === options.igAccountId)
        ) {
          ignored.push({
            reason: 'instagram_comment_from_account',
            raw: value,
          });
          continue;
        }
        const commentId = String(value.id ?? '');
        const message = String(value.text ?? '').trim();
        if (!commentId || !message) {
          ignored.push({ reason: 'instagram_comment_invalid', raw: value });
          continue;
        }
        const media = asRecord(value.media);
        const postUrl =
          typeof media.permalink === 'string' && media.permalink
            ? media.permalink
            : typeof media.shortcode === 'string' && media.shortcode
              ? `https://www.instagram.com/p/${media.shortcode}/`
              : null;
        events.push({
          eventType: 'instagram_comment',
          channel: 'INSTAGRAM_COMMENT',
          accountPlatform: 'INSTAGRAM',
          externalId: commentId,
          threadId: threadForComments(value, commentId),
          userId: senderId,
          userName: username
            ? `@${username}`
            : `Instagram user ${senderId.slice(-6) || commentId.slice(-6)}`,
          userHandle: username ? `@${username}` : null,
          message,
          attachmentUrl: null,
          postUrl,
          subject: 'Instagram comment',
          timestamp,
          raw: value,
        });
      }

      for (const rawEvent of Array.isArray(entry.messaging)
        ? entry.messaging
        : []) {
        const event = asRecord(rawEvent);
        if (event.read || event.delivery || event.reaction) {
          ignored.push({ reason: 'instagram_non_message_event', raw: event });
          continue;
        }
        const messageObj = asRecord(event.message);
        if (messageObj.is_echo) {
          ignored.push({ reason: 'instagram_echo', raw: event });
          continue;
        }
        const senderObj = asRecord(event.sender);
        const senderId = String(senderObj.id ?? '');
        if (
          !senderId ||
          senderId === entryIgId ||
          (options.igAccountId && senderId === options.igAccountId)
        ) {
          ignored.push({
            reason: 'instagram_dm_from_account_or_missing',
            raw: event,
          });
          continue;
        }
        const attachmentUrl = firstAttachmentUrl(messageObj);
        const body =
          String(messageObj.text ?? '').trim() ||
          (attachmentUrl ? '[Attachment]' : '');
        if (!body) {
          ignored.push({ reason: 'instagram_dm_empty', raw: event });
          continue;
        }
        const username = String(senderObj.username ?? '').trim();
        events.push({
          eventType: 'instagram_dm',
          channel: 'INSTAGRAM_DM',
          accountPlatform: 'INSTAGRAM',
          externalId: messageObj.mid ? String(messageObj.mid) : null,
          threadId: senderId,
          userId: senderId,
          userName: username
            ? `@${username}`
            : `Instagram user ${senderId.slice(-6)}`,
          userHandle: username ? `@${username}` : null,
          message: body,
          attachmentUrl,
          postUrl: null,
          subject: 'Instagram direct message',
          timestamp: toIsoTimestamp(event.timestamp ?? entry.time, fallbackNow),
          raw: event,
        });
      }
    }
    return { events, ignored };
  }

  if (object === 'whatsapp_business_account') {
    for (const rawEntry of entries) {
      const entry = asRecord(rawEntry);
      for (const rawChange of Array.isArray(entry.changes)
        ? entry.changes
        : []) {
        const change = asRecord(rawChange);
        const value = asRecord(change.value);
        if (String(change.field ?? '') !== 'messages') {
          ignored.push({
            reason: `whatsapp_change_${String(change.field ?? 'unknown')}`,
            raw: change,
          });
          continue;
        }
        const contacts = Array.isArray(value.contacts) ? value.contacts : [];
        const namesByWaId = new Map<string, string>();
        for (const rawContact of contacts) {
          const contact = asRecord(rawContact);
          const waId = String(contact.wa_id ?? '');
          const profileName = String(
            asRecord(contact.profile).name ?? '',
          ).trim();
          if (waId && profileName) namesByWaId.set(waId, profileName);
        }
        for (const rawMessage of Array.isArray(value.messages)
          ? value.messages
          : []) {
          const msg = asRecord(rawMessage);
          const from = String(msg.from ?? '');
          if (!from) {
            ignored.push({ reason: 'whatsapp_missing_from', raw: msg });
            continue;
          }
          const textBody = String(asRecord(msg.text).body ?? '').trim();
          const fallbackBody =
            String(
              asRecord(asRecord(msg.interactive).button_reply).title ?? '',
            ).trim() ||
            String(asRecord(msg.button).text ?? '').trim() ||
            (textBody ? '' : `[${String(msg.type ?? 'message')}]`);
          const body = textBody || fallbackBody;
          const attachmentUrl =
            String(
              asRecord(msg.image).link ?? asRecord(msg.document).link ?? '',
            ).trim() || null;
          events.push({
            eventType: 'whatsapp_message',
            channel: 'WHATSAPP',
            accountPlatform: 'WHATSAPP',
            externalId: msg.id ? String(msg.id) : null,
            threadId: from,
            userId: from,
            userName: namesByWaId.get(from) ?? `WhatsApp +${from}`,
            userHandle: `+${from}`,
            message: body,
            attachmentUrl,
            postUrl: null,
            subject: 'WhatsApp conversation',
            timestamp: toIsoTimestamp(msg.timestamp, fallbackNow),
            raw: msg,
          });
        }
      }
    }
    return { events, ignored };
  }

  ignored.push({
    reason: `unsupported_object_${object || 'unknown'}`,
    raw: payload,
  });
  return { events, ignored };
}
