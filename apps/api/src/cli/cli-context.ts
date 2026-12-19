/**
 * What an audit record can say about a CLI run, which has no console session to identify it. Run in a
 * container (`docker compose run migrate …`), the script sees nothing of the host by itself: Compose
 * passes PROXIAPAY_RELEASE, OPERATOR_USER and OPERATOR_SSH from the operator's shell (see the migrate
 * service). Run straight from a shell, USER and SSH_CONNECTION are read as they are.
 *
 * These are declared, never verified: anyone with a shell on the host could set them, so they sit under
 * `declared`, apart from what the script knows itself. The SSH client address and port lead to the key that
 * opened the session, in the host's sshd log.
 */
export interface CliContext {
  /** Set by the script itself. */
  channel: 'cli';
  script: string;
  /** The first administrator, created before anyone could be named as its author. */
  bootstrap?: true;
  /** What the operator's shell says of itself, unverified: kept apart so no reader takes it for proof. */
  declared?: { release?: string; os_user?: string; ssh_client_ip?: string; ssh_client_port?: number };
}

export function cliContext(script: string, env: Record<string, string | undefined> = process.env): CliContext {
  const declared: NonNullable<CliContext['declared']> = {};
  const release = env.PROXIAPAY_RELEASE?.trim();
  if (release) declared.release = release;
  const user = env.OPERATOR_USER?.trim() || env.USER?.trim();
  if (user) declared.os_user = user;
  // SSH_CONNECTION is "client-ip client-port server-ip server-port".
  const [ip, port] = (env.OPERATOR_SSH?.trim() || env.SSH_CONNECTION?.trim() || '').split(/\s+/);
  if (ip) declared.ssh_client_ip = ip;
  if (port && /^\d+$/.test(port)) declared.ssh_client_port = Number(port);
  return Object.keys(declared).length ? { channel: 'cli', script, declared } : { channel: 'cli', script };
}
