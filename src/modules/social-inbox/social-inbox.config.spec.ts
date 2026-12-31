import {
  getMetaSocialConfig,
  getSocialChannelConnections,
  getWebhookMissingEnv,
  isMetaConnectedChannel,
} from './social-inbox.config';

const META_KEYS = [
  'META_APP_ID',
  'META_APP_SECRET',
  'META_GRAPH_VERSION',
  'META_GRAPH_BASE_URL',
  'FACEBOOK_APP_ID',
  'FACEBOOK_APP_SECRET',
  'FACEBOOK_GRAPH_VERSION',
  'META_PAGE_ID',
  'META_PAGE_ACCESS_TOKEN',
  'FACEBOOK_PAGE_ACCESS_TOKEN',
  'META_PAGE_NAME',
  'META_IG_BUSINESS_ACCOUNT_ID',
  'INSTAGRAM_BUSINESS_ACCOUNT_ID',
  'META_IG_ACCESS_TOKEN',
  'META_IG_USERNAME',
  'INSTAGRAM_USERNAME',
  'META_WEBHOOK_VERIFY_TOKEN',
  'WHATSAPP_ACCESS_TOKEN',
  'WHATSAPP_PHONE_NUMBER_ID',
  'WHATSAPP_BUSINESS_ACCOUNT_ID',
  'WHATSAPP_DISPLAY_NAME',
];

describe('social-inbox config', () => {
  const original: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const key of META_KEYS) {
      original[key] = process.env[key];
      delete process.env[key];
    }
  });

  afterEach(() => {
    for (const key of META_KEYS) {
      if (original[key] === undefined) delete process.env[key];
      else process.env[key] = original[key];
    }
  });

  it('reports every Meta channel as unconfigured with actionable missing keys', () => {
    const config = getMetaSocialConfig();
    const channels = getSocialChannelConnections(config);
    expect(channels.map((c) => c.channel)).toEqual([
      'FACEBOOK_COMMENT',
      'MESSENGER',
      'INSTAGRAM_COMMENT',
      'INSTAGRAM_DM',
      'WHATSAPP',
    ]);
    expect(channels.every((c) => !c.configured && c.accountName === null)).toBe(
      true,
    );
    expect(channels[0].missing).toEqual([
      'META_PAGE_ID',
      'META_PAGE_ACCESS_TOKEN',
    ]);
    expect(channels[4].missing).toEqual([
      'WHATSAPP_PHONE_NUMBER_ID',
      'WHATSAPP_ACCESS_TOKEN',
    ]);
    expect(getWebhookMissingEnv(config)).toEqual([
      'META_APP_SECRET',
      'META_WEBHOOK_VERIFY_TOKEN',
    ]);
  });

  it('marks channels configured once env credentials exist and never exposes tokens', () => {
    process.env.META_PAGE_ID = 'page-42';
    process.env.META_PAGE_ACCESS_TOKEN = 'secret-page-token';
    process.env.META_PAGE_NAME = 'Alpona Studio';
    process.env.META_IG_BUSINESS_ACCOUNT_ID = 'ig-9';
    process.env.META_IG_USERNAME = 'alpona.bd';
    process.env.WHATSAPP_PHONE_NUMBER_ID = 'wa-phone-1';
    process.env.WHATSAPP_ACCESS_TOKEN = 'secret-wa-token';
    process.env.META_APP_SECRET = 'secret-app';
    process.env.META_WEBHOOK_VERIFY_TOKEN = 'verify-me';

    const config = getMetaSocialConfig();
    const channels = getSocialChannelConnections(config);
    const byChannel = Object.fromEntries(channels.map((c) => [c.channel, c]));

    expect(byChannel.FACEBOOK_COMMENT).toMatchObject({
      configured: true,
      accountName: 'Alpona Studio',
      missing: [],
    });
    expect(byChannel.MESSENGER.configured).toBe(true);
    // Instagram falls back to the Page token when no dedicated IG token is set.
    expect(byChannel.INSTAGRAM_DM).toMatchObject({
      configured: true,
      accountName: 'alpona.bd',
    });
    expect(byChannel.WHATSAPP.configured).toBe(true);
    expect(getWebhookMissingEnv(config)).toEqual([]);
    expect(JSON.stringify(channels)).not.toContain('secret-');
    expect(JSON.stringify(getWebhookMissingEnv(config))).not.toContain(
      'secret-',
    );
  });

  it('uses the graph version with a v-prefix and treats only Meta channels as reply-capable', () => {
    process.env.META_GRAPH_VERSION = '24.0';
    expect(getMetaSocialConfig().graphVersion).toBe('v24.0');
    process.env.META_GRAPH_VERSION = 'v99.0';
    expect(getMetaSocialConfig().graphVersion).toBe('v99.0');
    expect(isMetaConnectedChannel('WHATSAPP')).toBe(true);
    expect(isMetaConnectedChannel('YOUTUBE')).toBe(false);
  });
});
