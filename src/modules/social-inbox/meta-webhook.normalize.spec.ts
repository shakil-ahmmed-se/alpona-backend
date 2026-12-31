import { normalizeMetaPayload } from './meta-webhook.normalize';

const fixedNow = () => new Date('2026-12-29T10:00:00.000Z');

describe('normalizeMetaPayload', () => {
  it('normalizes Facebook Page comments and ignores other feed activity', () => {
    const result = normalizeMetaPayload(
      {
        object: 'page',
        entry: [
          {
            id: 'page-1',
            time: 1767000000,
            changes: [
              {
                field: 'feed',
                value: {
                  item: 'comment',
                  verb: 'add',
                  comment_id: 'cmt-1',
                  post_id: 'post-9',
                  from: { id: 'user-1', name: 'Nadia Rahman' },
                  message: '  Is this available in size M?  ',
                  permalink_url: 'https://facebook.com/post-9?comment_id=cmt-1',
                },
              },
              {
                field: 'feed',
                value: {
                  item: 'comment',
                  verb: 'add',
                  comment_id: 'cmt-2',
                  post_id: 'post-9',
                  from: { id: 'page-1', name: 'Alpona' },
                  message: 'Our own reply',
                },
              },
              {
                field: 'feed',
                value: {
                  item: 'like',
                  verb: 'add',
                  post_id: 'post-9',
                  from: { id: 'user-2' },
                },
              },
            ],
          },
        ],
      },
      { pageId: 'page-1', now: fixedNow },
    );

    expect(result.events).toHaveLength(1);
    expect(result.events[0]).toMatchObject({
      eventType: 'facebook_comment',
      channel: 'FACEBOOK_COMMENT',
      accountPlatform: 'FACEBOOK_PAGE',
      externalId: 'cmt-1',
      threadId: 'post-9',
      userId: 'user-1',
      userName: 'Nadia Rahman',
      message: 'Is this available in size M?',
      postUrl: 'https://facebook.com/post-9?comment_id=cmt-1',
    });
    expect(result.ignored.map((row) => row.reason)).toEqual([
      'facebook_comment_from_page',
      'feed_item_like',
    ]);
  });

  it('normalizes Messenger messages and ignores echoes and receipts', () => {
    const result = normalizeMetaPayload(
      {
        object: 'page',
        entry: [
          {
            id: 'page-1',
            time: 1767000000000,
            messaging: [
              {
                sender: { id: 'psid-1', name: 'Tanvir' },
                recipient: { id: 'page-1' },
                timestamp: 1767000000000,
                message: { mid: 'm-1', text: 'Do you deliver to Sylhet?' },
              },
              {
                sender: { id: 'page-1' },
                recipient: { id: 'psid-1' },
                timestamp: 1767000001000,
                message: { mid: 'm-2', text: 'Yes we do', is_echo: true },
              },
              {
                sender: { id: 'psid-1' },
                recipient: { id: 'page-1' },
                timestamp: 1767000002000,
                delivery: { mids: ['m-1'] },
              },
              {
                sender: { id: 'psid-2' },
                recipient: { id: 'page-1' },
                timestamp: 1767000003000,
                message: {
                  mid: 'm-3',
                  attachments: [
                    { payload: { url: 'https://cdn.example.com/ref.jpg' } },
                  ],
                },
              },
            ],
          },
        ],
      },
      { pageId: 'page-1', now: fixedNow },
    );

    expect(result.events).toHaveLength(2);
    expect(result.events[0]).toMatchObject({
      eventType: 'messenger_message',
      channel: 'MESSENGER',
      externalId: 'm-1',
      threadId: 'psid-1',
      userId: 'psid-1',
      userName: 'Tanvir',
      message: 'Do you deliver to Sylhet?',
    });
    expect(result.events[1]).toMatchObject({
      externalId: 'm-3',
      threadId: 'psid-2',
      message: '[Attachment]',
      attachmentUrl: 'https://cdn.example.com/ref.jpg',
    });
    expect(result.ignored).toHaveLength(2);
  });

  it('normalizes Instagram comments and DMs', () => {
    const result = normalizeMetaPayload(
      {
        object: 'instagram',
        entry: [
          {
            id: 'ig-1',
            time: 1767000100,
            changes: [
              {
                field: 'comments',
                value: {
                  id: 'igc-1',
                  text: 'Price please',
                  from: { id: 'ig-user-1', username: 'sadia.styles' },
                  media: {
                    id: 'media-7',
                    permalink: 'https://instagram.com/p/abc/',
                  },
                },
              },
            ],
            messaging: [
              {
                sender: { id: 'ig-user-2', username: 'farhan' },
                recipient: { id: 'ig-1' },
                timestamp: 1767000200000,
                message: { mid: 'igm-1', text: 'Share size chart' },
              },
            ],
          },
        ],
      },
      { igAccountId: 'ig-1', now: fixedNow },
    );

    expect(result.events.map((event) => event.eventType)).toEqual([
      'instagram_comment',
      'instagram_dm',
    ]);
    expect(result.events[0]).toMatchObject({
      channel: 'INSTAGRAM_COMMENT',
      accountPlatform: 'INSTAGRAM',
      externalId: 'igc-1',
      threadId: 'media-7',
      userHandle: '@sadia.styles',
      postUrl: 'https://instagram.com/p/abc/',
    });
    expect(result.events[1]).toMatchObject({
      channel: 'INSTAGRAM_DM',
      externalId: 'igm-1',
      threadId: 'ig-user-2',
      userName: '@farhan',
    });
  });

  it('normalizes WhatsApp Cloud API messages with contact names', () => {
    const result = normalizeMetaPayload(
      {
        object: 'whatsapp_business_account',
        entry: [
          {
            id: 'wa-biz-1',
            changes: [
              {
                field: 'messages',
                value: {
                  contacts: [
                    { wa_id: '8801712345678', profile: { name: 'Rumana' } },
                  ],
                  messages: [
                    {
                      id: 'wamid.1',
                      from: '8801712345678',
                      timestamp: '1767000300',
                      type: 'text',
                      text: { body: 'Is the jamdani saree in stock?' },
                    },
                    {
                      id: 'wamid.2',
                      from: '8801712345678',
                      timestamp: '1767000305',
                      type: 'image',
                      image: { link: 'https://lookaside.fbsbx.com/img.jpg' },
                    },
                  ],
                },
              },
            ],
          },
        ],
      },
      { waBusinessId: 'wa-biz-1', now: fixedNow },
    );

    expect(result.events).toHaveLength(2);
    expect(result.events[0]).toMatchObject({
      eventType: 'whatsapp_message',
      channel: 'WHATSAPP',
      externalId: 'wamid.1',
      threadId: '8801712345678',
      userName: 'Rumana',
      userHandle: '+8801712345678',
      message: 'Is the jamdani saree in stock?',
    });
    expect(result.events[1]).toMatchObject({
      externalId: 'wamid.2',
      message: '[image]',
      attachmentUrl: 'https://lookaside.fbsbx.com/img.jpg',
    });
  });

  it('ignores unsupported objects', () => {
    const result = normalizeMetaPayload(
      { object: 'user', entry: [] },
      { now: fixedNow },
    );
    expect(result.events).toHaveLength(0);
    expect(result.ignored[0].reason).toBe('unsupported_object_user');
  });
});
