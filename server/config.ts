import { readFileSync } from 'node:fs';
import { z } from 'zod';

const bool = z
  .enum(['true', 'false', '1', '0', 'yes', 'no'])
  .transform((v) => v === 'true' || v === '1' || v === 'yes');

const schema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  HOST: z.string().default('0.0.0.0'),
  // How many reverse proxies sit in front of this server. 0 means the socket
  // address is the client. Only raise this when you control every hop,
  // otherwise anyone can spoof X-Forwarded-For and dodge the rate limiter.
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(0),
  // Send Strict-Transport-Security. Turn on once the site is served over HTTPS.
  HSTS: bool.default(false),
  // Requests per minute, per client.
  RATE_LIMIT_API: z.coerce.number().int().min(10).max(10_000).default(180),
  RATE_LIMIT_IMAGES: z.coerce.number().int().min(10).max(10_000).default(90),
  RATE_LIMIT_AIRCRAFT: z.coerce.number().int().min(5).max(10_000).default(40),
  RATE_LIMIT_LIVE: z.coerce.number().int().min(20).max(10_000).default(150),
  // Set to false to stop polling upstream sources (useful in tests).
  POLL: bool.default(true),
  // Serve HTTPS directly. Point these at a PEM certificate chain and key.
  TLS_CERT_FILE: z.string().optional(),
  TLS_KEY_FILE: z.string().optional(),
  TLS_MIN_VERSION: z.enum(['TLSv1.2', 'TLSv1.3']).default('TLSv1.3'),
  // Comma-separated host names this server answers to, e.g.
  // "marsad.example.com". Requests for any other Host are refused, which
  // blocks DNS rebinding. Empty means any host (fine behind a proxy that
  // already checks it).
  ALLOWED_HOSTS: z
    .string()
    .default('')
    .transform((v) => v.split(',').map((h) => h.trim().toLowerCase()).filter(Boolean)),
  // Origins people may add their own cameras from, e.g.
  // "https://cams.myhome.example,https://nvr.tail1234.ts.net". Each must be
  // https. The browser loads those feeds directly; this server never
  // fetches them. Empty means personal cameras are switched off.
  PERSONAL_CAMERA_ORIGINS: z
    .string()
    .default('')
    .transform((v, ctx) => {
      const out: string[] = [];
      for (const raw of v.split(',').map((s) => s.trim()).filter(Boolean)) {
        try {
          const u = new URL(raw);
          if (u.protocol !== 'https:' || u.pathname !== '/' || u.search || u.username || u.password) throw new Error();
          out.push(u.origin);
        } catch {
          ctx.addIssue({ code: 'custom', message: `${raw} must be a plain https origin like https://cams.example.com` });
        }
      }
      return out.slice(0, 20);
    }),
  LOG_REQUESTS: bool.default(true),
  // TfL asks API users to register. Put your app key here; it stays on the
  // server and is never sent to browsers.
  TFL_APP_KEY: z
    .string()
    .regex(/^[A-Za-z0-9]{16,64}$/, 'should be the key from api-portal.tfl.gov.uk')
    .optional(),
  // RainViewer's free radar is for personal and educational use only, so
  // the rain layer stays off unless the operator turns it on.
  ENABLE_RAINVIEWER: bool.default(false),
  // Ships. Finnish and Baltic waters come from Digitraffic with no key.
  // Norwegian waters need a free BarentsWatch API client (scope "ais").
  ENABLE_SHIPS: bool.default(true),
  // World news headlines from the GDELT Project (open data, no key).
  ENABLE_NEWS: bool.default(true),
  // Webcams worldwide, including the Middle East, from the Windy Webcams API.
  // Free key from https://api.windy.com/keys. Leave empty to keep them off.
  WINDY_WEBCAMS_KEY: z.string().regex(/^[A-Za-z0-9_-]{16,128}$/, 'should be the key from api.windy.com/keys').optional(),
  // Road cameras from the 511 services of Ontario, Alberta, Alaska and Idaho.
  // Each needs its own free developer key (sign in on the service, then
  // Developers, API Documentation). Leave one empty to skip that service.
  ONTARIO511_KEY: z.string().regex(/^[A-Za-z0-9_-]{16,128}$/, 'should be the developer key from 511on.ca').optional(),
  ALBERTA511_KEY: z.string().regex(/^[A-Za-z0-9_-]{16,128}$/, 'should be the developer key from 511.alberta.ca').optional(),
  ALASKA511_KEY: z.string().regex(/^[A-Za-z0-9_-]{16,128}$/, 'should be the developer key from 511.alaska.gov').optional(),
  IDAHO511_KEY: z.string().regex(/^[A-Za-z0-9_-]{16,128}$/, 'should be the developer key from 511.idaho.gov').optional(),
  // Queensland road cameras from QLDTraffic (TMR). Ask TMR for a key by
  // emailing QLDTraffic@tmr.qld.gov.au with your organisation, contact,
  // email and application name.
  QLDTRAFFIC_KEY: z.string().regex(/^[A-Za-z0-9_-]{16,128}$/, 'should be the QLDTraffic API key from TMR').optional(),
  // Path to an ffmpeg binary (with libx264). With it, live video that
  // browsers cannot decode (some Maryland cameras) is re-encoded on the fly.
  FFMPEG_PATH: z.string().regex(/^\/[A-Za-z0-9_./-]{1,200}$/, 'should be an absolute path to ffmpeg').refine((v) => !v.includes('..'), 'should not contain ..').optional(),
  BARENTSWATCH_CLIENT_ID: z.string().regex(/^[^\s:]{3,200}$/, 'looks wrong').optional(),
  BARENTSWATCH_CLIENT_SECRET: z.string().regex(/^\S{8,200}$/, 'looks wrong').optional(),
  // Push alerts. Generate a key pair once with `node dist/server/vapid.js`
  // and keep the private key secret. Leave empty to switch push off.
  PUSH_VAPID_PUBLIC_KEY: z.string().regex(/^[A-Za-z0-9_-]{86,88}$/, 'should be a base64url P-256 public key').optional(),
  PUSH_VAPID_PRIVATE_KEY: z.string().regex(/^[A-Za-z0-9_-]{42,44}$/, 'should be a base64url P-256 private key').optional(),
  // Who push services can contact about this server: mailto: or https: URL.
  PUSH_CONTACT: z
    .string()
    .regex(/^(mailto:[^\s@]+@[^\s@]+|https:\/\/\S+)$/, 'should be mailto:you@example.com or an https URL')
    .optional(),
  // Where subscriptions are kept, encrypted. Needs a writable volume.
  PUSH_STORE_FILE: z.string().default('data/push-subscriptions.bin'),
  PUSH_MAX_SUBSCRIPTIONS: z.coerce.number().int().min(1).max(100_000).default(10_000),
  RATE_LIMIT_PUSH: z.coerce.number().int().min(2).max(1_000).default(12),
  // An extra secret mixed into every key this server derives (push store,
  // audit log). With it set, the files on the data volume are useless even
  // to someone who also has the VAPID key. 32+ characters; generate with
  // `openssl rand -base64 48`. Prefer MARSAD_SECRET_FILE for Docker secrets.
  MARSAD_SECRET: z.string().regex(/^\S{32,512}$/, 'should be 32 or more random characters with no spaces').optional(),
  // Where the server keeps its own random key when MARSAD_SECRET is not set.
  SERVER_KEY_FILE: z.string().default('data/server.key'),
  // The audit log: what the server did and refused, encrypted and chained.
  // It never records IP addresses, places, or what anyone looked at.
  AUDIT_LOG: bool.default(true),
  AUDIT_LOG_FILE: z.string().default('data/audit.log'),
  AUDIT_LOG_MAX_MB: z.coerce.number().int().min(1).max(1_000).default(10),
  AUDIT_LOG_KEEP: z.coerce.number().int().min(1).max(100).default(5),
});

// Secrets can come from files (Docker and Kubernetes secrets) rather than
// the environment, which leaks into process listings and crash dumps.
const FROM_FILE = ['MARSAD_SECRET', 'PUSH_VAPID_PRIVATE_KEY', 'TFL_APP_KEY', 'WINDY_WEBCAMS_KEY', 'ONTARIO511_KEY', 'ALBERTA511_KEY', 'ALASKA511_KEY', 'IDAHO511_KEY', 'QLDTRAFFIC_KEY', 'BARENTSWATCH_CLIENT_ID', 'BARENTSWATCH_CLIENT_SECRET'] as const;

function withSecretFiles(env: NodeJS.ProcessEnv, read: (f: string) => string): NodeJS.ProcessEnv {
  const out = { ...env };
  for (const name of FROM_FILE) {
    const file = env[`${name}_FILE`];
    if (!file) continue;
    if (env[name]) throw new Error(`Invalid environment: set ${name} or ${name}_FILE, not both`);
    let value: string;
    try {
      value = read(file).trim();
    } catch {
      throw new Error(`Invalid environment: ${name}_FILE points at a file that cannot be read`);
    }
    out[name] = value;
  }
  return out;
}

export type Config = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env, read: (f: string) => string = (f) => readFileSync(f, 'utf8')): Config {
  const parsed = schema.safeParse(withSecretFiles(env, read));
  if (!parsed.success) {
    const problems = parsed.error.issues
      .map((i) => `  ${i.path.join('.')}: ${i.message}`)
      .join('\n');
    throw new Error(`Invalid environment:\n${problems}`);
  }
  const c = parsed.data;
  if (Boolean(c.TLS_CERT_FILE) !== Boolean(c.TLS_KEY_FILE)) {
    throw new Error('Invalid environment: set both TLS_CERT_FILE and TLS_KEY_FILE, or neither');
  }
  if (Boolean(c.BARENTSWATCH_CLIENT_ID) !== Boolean(c.BARENTSWATCH_CLIENT_SECRET)) {
    throw new Error('Invalid environment: set both BARENTSWATCH_CLIENT_ID and BARENTSWATCH_CLIENT_SECRET, or neither');
  }
  const push = [c.PUSH_VAPID_PUBLIC_KEY, c.PUSH_VAPID_PRIVATE_KEY, c.PUSH_CONTACT].filter(Boolean).length;
  if (push !== 0 && push !== 3) {
    throw new Error('Invalid environment: push needs PUSH_VAPID_PUBLIC_KEY, PUSH_VAPID_PRIVATE_KEY and PUSH_CONTACT together');
  }
  return c;
}
