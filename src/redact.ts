/** Masks secrets before any text leaves the runner. */
import type { Step, TestCase } from './types.js';

const DEFAULT_PATTERNS: [RegExp, string][] = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '<PRIVATE_KEY>'],
  [/\b(authorization|proxy-authorization)\s*[:=]\s*["']?[^\s"',}]+(\s+[^\s"',}]+)?/gi, '$1: <REDACTED>'],
  [/\bbearer\s+[a-z0-9._~+/=-]{8,}/gi, 'Bearer <REDACTED>'],
  [/\beyJ[a-zA-Z0-9_-]{8,}\.[a-zA-Z0-9_-]{8,}\.[a-zA-Z0-9_-]{8,}\b/g, '<JWT>'],
  [/\bsk-ant-[a-zA-Z0-9_-]{10,}/g, '<ANTHROPIC_KEY>'],
  [/\bsk-[a-zA-Z0-9_-]{20,}/g, '<OPENAI_KEY>'],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, '<GITHUB_TOKEN>'],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, '<GITHUB_TOKEN>'],
  [/\b(AKIA|ASIA)[A-Z0-9]{16}\b/g, '<AWS_KEY>'],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/g, '<SLACK_TOKEN>'],
  [/(\/\/[^/\s:@]+:)[^@\s/]+@/g, '$1<REDACTED>@'],
  // Cookie / Set-Cookie headers: everything after the header name, when it looks like name=value.
  [/\b(set-cookie|cookie)(["']?\s*:\s*["']?)[^=\s;"']+=[^\r\n"']*/gi, '$1$2<REDACTED>'],
  // Session, token and signature query parameters (OAuth codes, presigned S3/GCS URLs, Azure SAS).
  [
    /([?&](?:token|access_token|id_token|refresh_token|auth|session|session_?id|sid|sig|signature|code|key|api_?key|x-amz-signature|x-amz-credential|x-amz-security-token|x-goog-signature|x-goog-credential)=)[^&#\s"'<>]+/gi,
    '$1<REDACTED>',
  ],
  // Azure storage / service bus connection strings.
  [/\b(AccountKey|SharedAccessKey|SharedAccessSignature)=[^;\s"']+/gi, '$1=<REDACTED>'],
  // Token headers (x-api-key, api-key and Azure api-key are covered by api[_-]?key below).
  [/\b((?:x-)?(?:auth|access|csrf|xsrf|session)-token|ocp-apim-subscription-key|x-goog-api-key)(["']?\s*[:=]\s*)["']?[^\s"',}&]+/gi, '$1$2<REDACTED>'],
  [/\b(password|passwd|pwd|secret|api[_-]?key|access[_-]?token|client[_-]?secret)(["']?\s*[:=]\s*)["']?[^\s"',}&]+/gi, '$1$2<REDACTED>'],
  [/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, '<EMAIL>'],
];

export function redact(text: string, extra: RegExp[] = []): string {
  let out = text;
  for (const [re, repl] of DEFAULT_PATTERNS) out = out.replace(re, repl);
  for (const re of extra) out = out.replace(re, '<REDACTED>');
  return out;
}

/**
 * Masks secrets in the text of a test result before it is written into a report that
 * may be published (GitHub Pages is public even for private repos). Covers error
 * messages, stacks, snippets, step titles and errors, stdout/stderr, inline text
 * attachments and annotations. Binary attachments (screenshots, videos, traces) cannot
 * be redacted. Titles and file paths are left alone: test ids are built from them.
 * Returns how many fields changed.
 */
export function redactTest(test: TestCase, extra: RegExp[] = []): number {
  let changed = 0;
  const r = (s: string): string => {
    const out = redact(s, extra);
    if (out !== s) changed++;
    return out;
  };
  const opt = (s: string | undefined): string | undefined => (s === undefined ? s : r(s));
  const steps = (list: Step[]): void => {
    for (const st of list) {
      st.title = r(st.title);
      st.error = opt(st.error);
      steps(st.steps ?? []);
    }
  };
  for (const a of test.annotations ?? []) a.description = opt(a.description);
  for (const at of test.attempts ?? []) {
    for (const e of at.errors ?? []) {
      e.message = r(e.message);
      e.stack = opt(e.stack);
      e.snippet = opt(e.snippet);
    }
    steps(at.steps ?? []);
    at.stdout = (at.stdout ?? []).map(r);
    at.stderr = (at.stderr ?? []).map(r);
    for (const att of at.attachments ?? []) att.body = opt(att.body);
  }
  return changed;
}
