export type MailMode = 'disabled' | 'log' | 'resend';
export type MailProvider = 'disabled' | 'log' | 'resend';

export interface MailConfig {
  mode: MailMode;
  provider: MailProvider;
  from: string;
  apiKey: string;
  appName: string;
  frontendUrl: string;
}

export interface PublicMailStatus {
  enabled: boolean;
  mode: MailMode;
  provider: MailProvider;
  from: string;
}

const DEFAULT_FROM = 'Alpona <no-reply@alpona.local>';

function firstFrontendOrigin(raw: string | undefined): string {
  const first = (raw ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean)[0];
  return (first || 'http://localhost:3001').replace(/\/+$/, '');
}

/**
 * Email delivery is env-driven and dependency-free. Secrets are read at call
 * time so tests and rotating credentials never require a process restart.
 *
 * Modes:
 * - `resend`: MAIL_PROVIDER=resend (or RESEND_API_KEY + MAIL_FROM) with an API
 *   key and verified sender; sends through Resend's HTTPS API.
 * - `log`: MAIL_PROVIDER=log (or MAIL_LOG_ONLY=true); formats and logs mail
 *   without sending. Used for staging / local verification.
 * - `disabled`: nothing configured; sends are no-ops and never throw.
 */
export function readMailConfig(
  env: NodeJS.ProcessEnv = process.env,
): MailConfig {
  const providerRaw = (env.MAIL_PROVIDER ?? '').trim().toLowerCase();
  const apiKey = (env.RESEND_API_KEY ?? env.MAIL_API_KEY ?? '').trim();
  const from = (env.MAIL_FROM ?? '').trim();
  const appName = (env.STORE_NAME ?? '').trim() || 'Alpona';
  const frontendUrl = firstFrontendOrigin(
    env.FRONTEND_URL ?? env.FRONTEND_ORIGIN,
  );

  let mode: MailMode = 'disabled';
  if (
    (providerRaw === 'resend' || (!providerRaw && apiKey && from)) &&
    apiKey &&
    from
  ) {
    mode = 'resend';
  } else if (
    providerRaw === 'log' ||
    providerRaw === 'console' ||
    env.MAIL_LOG_ONLY === 'true'
  ) {
    mode = 'log';
  }

  return {
    mode,
    provider: mode,
    from: from || DEFAULT_FROM,
    apiKey: mode === 'resend' ? apiKey : '',
    appName,
    frontendUrl,
  };
}

/** Safe view for API responses: never includes credentials. */
export function getPublicMailStatus(
  config: MailConfig = readMailConfig(),
): PublicMailStatus {
  return {
    enabled: config.mode !== 'disabled',
    mode: config.mode,
    provider: config.provider,
    from: config.mode === 'disabled' ? '' : config.from,
  };
}
