/**
 * Sentry error reporting, opt-in via VITE_SENTRY_DSN.
 * Phase 44: @sentry/react is dynamically imported ONLY when a DSN is
 * configured, so it never sits in the critical-path bundle for the
 * (current) no-DSN deployment. PII stays off.
 */
let started = false

export function initSentry(): boolean {
  if (started) return true
  const dsn = String(import.meta.env.VITE_SENTRY_DSN || '').trim()
  if (!dsn) return false
  started = true
  const version = String(import.meta.env.VITE_APP_VERSION || '1.2.2')
  void import('@sentry/react').then((Sentry) => {
    Sentry.init({
      dsn,
      environment: String(import.meta.env.VITE_SENTRY_ENVIRONMENT || import.meta.env.MODE),
      release: `kb-chat@${version}`,
      tracesSampleRate: 0,
      sendDefaultPii: false,
      ignoreErrors: [
        'ResizeObserver loop limit exceeded',
        'ResizeObserver loop completed with undelivered notifications',
        'Non-Error promise rejection captured',
      ],
    })
  }).catch(() => {})
  return true
}
