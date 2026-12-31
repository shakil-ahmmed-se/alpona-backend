export const SOCIAL_CHANNELS = [
  'FACEBOOK_COMMENT',
  'MESSENGER',
  'INSTAGRAM_COMMENT',
  'INSTAGRAM_DM',
  'WHATSAPP',
  'YOUTUBE',
  'TIKTOK',
  'GOOGLE_BUSINESS',
] as const;

export type SocialChannel = (typeof SOCIAL_CHANNELS)[number];

export const META_CONNECTED_CHANNELS: SocialChannel[] = [
  'FACEBOOK_COMMENT',
  'MESSENGER',
  'INSTAGRAM_COMMENT',
  'INSTAGRAM_DM',
  'WHATSAPP',
];

export const SOCIAL_STATUSES = ['NEW', 'IN_PROGRESS', 'RESOLVED'] as const;
export type SocialConversationStatus = (typeof SOCIAL_STATUSES)[number];

export const SOCIAL_CHANNEL_LABELS: Record<SocialChannel, string> = {
  FACEBOOK_COMMENT: 'Facebook comments',
  MESSENGER: 'Messenger',
  INSTAGRAM_COMMENT: 'Instagram comments',
  INSTAGRAM_DM: 'Instagram DMs',
  WHATSAPP: 'WhatsApp',
  YOUTUBE: 'YouTube',
  TIKTOK: 'TikTok',
  GOOGLE_BUSINESS: 'Google Business',
};

export function isSocialChannel(value: unknown): value is SocialChannel {
  return (
    typeof value === 'string' &&
    (SOCIAL_CHANNELS as readonly string[]).includes(value)
  );
}

export function isMetaConnectedChannel(
  channel: SocialChannel,
): channel is
  | 'FACEBOOK_COMMENT'
  | 'MESSENGER'
  | 'INSTAGRAM_COMMENT'
  | 'INSTAGRAM_DM'
  | 'WHATSAPP' {
  return META_CONNECTED_CHANNELS.includes(channel);
}

export interface MetaSocialConfig {
  appId: string;
  appSecret: string;
  graphVersion: string;
  graphBaseUrl: string;
  pageId: string;
  pageAccessToken: string;
  pageName: string;
  igBusinessAccountId: string;
  igAccessToken: string;
  igUsername: string;
  webhookVerifyToken: string;
  whatsappAccessToken: string;
  whatsappPhoneNumberId: string;
  whatsappBusinessAccountId: string;
  whatsappDisplayName: string;
}

function readEnv(key: string): string {
  return process.env[key]?.trim() ?? '';
}

function readFirstEnv(...keys: string[]): string {
  for (const key of keys) {
    const value = readEnv(key);
    if (value) return value;
  }
  return '';
}

function normalizeGraphVersion(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return 'v23.0';
  return /^v\d+(\.\d+)?$/i.test(trimmed)
    ? trimmed.toLowerCase()
    : `v${trimmed}`;
}

/**
 * Reads Meta / Facebook configuration at call time so operators can update the
 * server env and restart without code changes. Access tokens remain server-side
 * and are never stored in the database or returned by admin endpoints.
 */
export function getMetaSocialConfig(): MetaSocialConfig {
  const pageAccessToken = readFirstEnv(
    'META_PAGE_ACCESS_TOKEN',
    'FACEBOOK_PAGE_ACCESS_TOKEN',
  );
  return {
    appId: readFirstEnv('META_APP_ID', 'FACEBOOK_APP_ID'),
    appSecret: readFirstEnv('META_APP_SECRET', 'FACEBOOK_APP_SECRET'),
    graphVersion: normalizeGraphVersion(
      readFirstEnv('META_GRAPH_VERSION', 'FACEBOOK_GRAPH_VERSION'),
    ),
    graphBaseUrl: (
      readFirstEnv('META_GRAPH_BASE_URL') || 'https://graph.facebook.com'
    ).replace(/\/+$/, ''),
    pageId: readEnv('META_PAGE_ID'),
    pageAccessToken,
    pageName: readFirstEnv('META_PAGE_NAME', 'FACEBOOK_PAGE_NAME'),
    igBusinessAccountId: readFirstEnv(
      'META_IG_BUSINESS_ACCOUNT_ID',
      'INSTAGRAM_BUSINESS_ACCOUNT_ID',
    ),
    igAccessToken: readFirstEnv('META_IG_ACCESS_TOKEN') || pageAccessToken,
    igUsername: readFirstEnv('META_IG_USERNAME', 'INSTAGRAM_USERNAME'),
    webhookVerifyToken: readEnv('META_WEBHOOK_VERIFY_TOKEN'),
    whatsappAccessToken: readEnv('WHATSAPP_ACCESS_TOKEN'),
    whatsappPhoneNumberId: readEnv('WHATSAPP_PHONE_NUMBER_ID'),
    whatsappBusinessAccountId: readEnv('WHATSAPP_BUSINESS_ACCOUNT_ID'),
    whatsappDisplayName: readFirstEnv('WHATSAPP_DISPLAY_NAME'),
  };
}

export interface SocialChannelConnection {
  channel: SocialChannel;
  label: string;
  configured: boolean;
  accountName: string | null;
  missing: string[];
}

export function getSocialChannelConnections(
  config: MetaSocialConfig = getMetaSocialConfig(),
): SocialChannelConnection[] {
  const facebookMissing = [
    ...(config.pageId ? [] : ['META_PAGE_ID']),
    ...(config.pageAccessToken ? [] : ['META_PAGE_ACCESS_TOKEN']),
  ];
  const instagramMissing = [
    ...(config.igBusinessAccountId ? [] : ['META_IG_BUSINESS_ACCOUNT_ID']),
    ...(config.igAccessToken ? [] : ['META_PAGE_ACCESS_TOKEN']),
  ];
  const whatsappMissing = [
    ...(config.whatsappPhoneNumberId ? [] : ['WHATSAPP_PHONE_NUMBER_ID']),
    ...(config.whatsappAccessToken ? [] : ['WHATSAPP_ACCESS_TOKEN']),
  ];
  const pageLabel = config.pageName || config.pageId || null;
  const igLabel = config.igUsername || config.igBusinessAccountId || null;
  const waLabel =
    config.whatsappDisplayName || config.whatsappPhoneNumberId || null;

  const row = (
    channel: SocialChannel,
    missing: string[],
    accountName: string | null,
  ): SocialChannelConnection => ({
    channel,
    label: SOCIAL_CHANNEL_LABELS[channel],
    configured: missing.length === 0,
    accountName: missing.length === 0 ? accountName : null,
    missing,
  });

  return [
    row('FACEBOOK_COMMENT', facebookMissing, pageLabel),
    row('MESSENGER', facebookMissing, pageLabel),
    row('INSTAGRAM_COMMENT', instagramMissing, igLabel),
    row('INSTAGRAM_DM', instagramMissing, igLabel),
    row('WHATSAPP', whatsappMissing, waLabel),
  ];
}

export function getWebhookMissingEnv(
  config: MetaSocialConfig = getMetaSocialConfig(),
): string[] {
  return [
    ...(config.appSecret ? [] : ['META_APP_SECRET']),
    ...(config.webhookVerifyToken ? [] : ['META_WEBHOOK_VERIFY_TOKEN']),
  ];
}
