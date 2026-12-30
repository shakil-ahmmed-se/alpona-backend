import { getPublicMailStatus, readMailConfig } from './mail.config';
import { MailService } from './mail.service';
import {
  escapeHtml,
  formatBdt,
  orderConfirmationEmail,
  welcomeEmail,
} from './mail.templates';

describe('mail config', () => {
  it('defaults to disabled when nothing is configured', () => {
    const config = readMailConfig({} as NodeJS.ProcessEnv);
    expect(config.mode).toBe('disabled');
    expect(getPublicMailStatus(config)).toEqual({
      enabled: false,
      mode: 'disabled',
      provider: 'disabled',
      from: '',
    });
  });

  it('enables resend mode when provider, key and sender are present', () => {
    const config = readMailConfig({
      MAIL_PROVIDER: 'resend',
      RESEND_API_KEY: 're_secret',
      MAIL_FROM: 'Alpona <hello@alpona.test>',
    } as NodeJS.ProcessEnv);
    expect(config.mode).toBe('resend');
    expect(config.apiKey).toBe('re_secret');
    const status = getPublicMailStatus(config);
    expect(status.enabled).toBe(true);
    expect(status.provider).toBe('resend');
    // Secrets must never leak through the public status payload.
    expect(JSON.stringify(status)).not.toContain('re_secret');
  });

  it('supports log-only mode for staging verification', () => {
    const config = readMailConfig({
      MAIL_LOG_ONLY: 'true',
    } as NodeJS.ProcessEnv);
    expect(config.mode).toBe('log');
    expect(config.from).toContain('@');
  });

  it('trims the first frontend origin from a comma-separated list', () => {
    const config = readMailConfig({
      FRONTEND_URL: 'https://shop.alpona.test/, http://localhost:3001',
    } as NodeJS.ProcessEnv);
    expect(config.frontendUrl).toBe('https://shop.alpona.test');
  });
});

describe('mail templates', () => {
  it('formats poisha as grouped BDT', () => {
    expect(formatBdt(215050)).toBe('BDT 2,150.50');
    expect(formatBdt(0)).toBe('BDT 0.00');
    expect(formatBdt(Number.NaN)).toBe('BDT 0.00');
  });

  it('escapes HTML injection in names and comments', () => {
    expect(escapeHtml('<img src=x onerror="alert(1)">')).toBe(
      '&lt;img src=x onerror=&quot;alert(1)&quot;&gt;',
    );
    const email = welcomeEmail({
      name: '<b>Rahim</b>',
      appName: 'Alpona',
      frontendUrl: 'https://alpona.test',
    });
    expect(email.html).toContain('&lt;b&gt;Rahim&lt;/b&gt;');
    expect(email.html).not.toContain('<b>Rahim</b>');
  });

  it('includes order total and payment status in order confirmations', () => {
    const email = orderConfirmationEmail({
      orderNumber: 'ALP-2026-000001',
      customerName: 'Rahim',
      grandTotalPoisha: 215050,
      paymentMethod: 'COD',
      paymentStatus: 'UNPAID',
      appName: 'Alpona',
      frontendUrl: 'https://alpona.test',
    });
    expect(email.subject).toContain('ALP-2026-000001');
    expect(email.text).toContain('BDT 2,150.50');
    expect(email.text).toContain('COD, UNPAID');
  });
});

describe('MailService', () => {
  const originalEnv = { ...process.env };
  const originalFetch = global.fetch;

  afterEach(() => {
    process.env = { ...originalEnv };
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('never throws when delivery is disabled', async () => {
    delete process.env.MAIL_PROVIDER;
    delete process.env.RESEND_API_KEY;
    delete process.env.MAIL_LOG_ONLY;
    delete process.env.MAIL_FROM;
    const service = new MailService();
    await expect(
      service.send({ to: 'a@b.test', subject: 'Hi', text: 'Hello' }),
    ).resolves.toMatchObject({ ok: false, mode: 'disabled' });
  });

  it('posts to the Resend API when configured and reports success', async () => {
    process.env.MAIL_PROVIDER = 'resend';
    process.env.RESEND_API_KEY = 're_test_key';
    process.env.MAIL_FROM = 'Alpona <hello@alpona.test>';
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ id: 'email_123' }),
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    const service = new MailService();
    const result = await service.send({
      to: 'customer@alpona.test',
      subject: 'Order confirmed',
      text: 'Thanks!',
      html: '<p>Thanks!</p>',
    });
    expect(result).toEqual({ ok: true, mode: 'resend', id: 'email_123' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.resend.com/emails');
    expect(init.method).toBe('POST');
    expect(init.headers.Authorization).toBe('Bearer re_test_key');
    const payload = JSON.parse(init.body);
    expect(payload.to).toEqual(['customer@alpona.test']);
    expect(payload.from).toBe('Alpona <hello@alpona.test>');
  });

  it('returns a failed result instead of throwing on network errors', async () => {
    process.env.MAIL_PROVIDER = 'resend';
    process.env.RESEND_API_KEY = 're_test_key';
    process.env.MAIL_FROM = 'Alpona <hello@alpona.test>';
    global.fetch = jest
      .fn()
      .mockRejectedValue(new Error('network down')) as unknown as typeof fetch;
    const service = new MailService();
    const result = await service.send({
      to: 'customer@alpona.test',
      subject: 'Test',
      text: 'Test',
    });
    expect(result.ok).toBe(false);
    expect(result.mode).toBe('resend');
    expect(result.error).toContain('network down');
  });

  it('succeeds without network calls in log mode', async () => {
    process.env.MAIL_PROVIDER = 'log';
    const fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;
    const service = new MailService();
    const result = await service.send({
      to: 'customer@alpona.test',
      subject: 'Logged',
      text: 'Logged body',
    });
    expect(result).toEqual({ ok: true, mode: 'log' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
