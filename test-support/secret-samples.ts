/**
 * One made-up credential per label in `runners/runner-signals.json`, for the
 * suites that check what a redaction leaves behind. Joined at run time where a
 * provider's push scanner would take the literal for a real one.
 */
export const SECRET_SAMPLES: Readonly<Record<string, string>> = {
  "github-token": "ghp_0123456789abcdefghijABCDEF",
  "anthropic-key": "sk-ant-api03-abcdefghijklmnop",
  "openai-key": "sk-proj-abcdefghijklmnopqrstuvw",
  "doppler-token": "dp.pt.abcdefghijklmnop",
  "supabase-key": "sb_secret_abcdefghijkl",
  "aws-key": "AKIAIOSFODNN7EXAMPLE",
  jwt: "eyJhbGciOi.eyJzdWIiOi.SflKxwRJSM",
  bearer: "Authorization: Bearer abcdefghijklmnop",
  "buildkite-token": "bkua_abcdefghijklmnopqrstuvwxyz",
  "slack-token": ["xoxb", "0123456789", "abcdef"].join("-"),
  "discord-webhook": "https://discord.com/api/webhooks/123456789/abcDEF_ghi-jkl",
  "push-endpoint": "https://fcm.googleapis.com/fcm/send/abcDEF_ghi:jklMNO-pqr",
  "atlassian-token": ["ATATT", "0123456789abcdefghijABCDEF"].join(""),
  "connection-string": "postgres://user:hunter2@localhost:5432/db",
  "private-key": "-----BEGIN RSA PRIVATE KEY-----",
};

/** Values a variable can hold that a JSON string has to escape. */
export const ESCAPED_VALUES: readonly string[] = [
  'quo"ted-value-123456"',
  "back\\slash-value-123456\\",
  "first-line-123456\nsecond-line-123456\nend",
];
