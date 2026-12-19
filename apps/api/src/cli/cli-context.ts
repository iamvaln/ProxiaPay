/**
 * What an audit record can say about a CLI run, which has no console session to identify it. Run in a
 * container (`docker compose run migrate …`), the script sees nothing of the host by itself: Compose
 * passes PROXIAPAY_RELEASE, OPERATOR_USER and OPERATOR_SSH from the operator's shell (see the migrate
 * service). Run straight from a shell, USER and SSH_CONNECTION are read as they are.
 *
 * Declarative: anyone with a shell on the host could set these. The SSH client address and port lead to
 * the key that opened the session, in the host's sshd log.
 */
export interface CliContext {
  channel: 'cli';
  script: string;
  release?: string;
  os_user?: string;
  ssh_client_ip?: string;
  ssh_client_port?: number;
  /** The first administrator, created before anyone could be named as its author. */
  bootstrap?: true;
}

export function cliContext(script: string, env: Record<string, string | undefined> = process.env): CliContext {
  const context: CliContext = { channel: 'cli', script };
  const release = env.PROXIAPAY_RELEASE?.trim();
  if (release) context.release = release;
  const user = env.OPERATOR_USER?.trim() || env.USER?.trim();
  if (user) context.os_user = user;
  // SSH_CONNECTION is "client-ip client-port server-ip server-port".
  const [ip, port] = (env.OPERATOR_SSH?.trim() || env.SSH_CONNECTION?.trim() || '').split(/\s+/);
  if (ip) context.ssh_client_ip = ip;
  if (port && /^\d+$/.test(port)) context.ssh_client_port = Number(port);
  return context;
}
