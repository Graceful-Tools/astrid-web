/**
 * A Redis-protocol server that knows only pub/sub (ADEV-1293): enough RESP2 for
 * the real node-redis client to connect, SUBSCRIBE, PING and be dropped, over
 * TCP or TLS. It runs everywhere, and a test can cut connections or refuse them,
 * which a shared Redis would not allow.
 */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import tls from 'node:tls'

const bulk = (s: string) => `$${Buffer.byteLength(s)}\r\n${s}\r\n`

/** Whole commands from the front of `buffer`, and how many bytes they used. */
function parse(buffer: Buffer): { commands: string[][]; used: number } {
  const commands: string[][] = []
  let used = 0
  const line = (at: number) => {
    const end = buffer.indexOf('\r\n', at)
    return end < 0 ? null : { text: buffer.toString('utf8', at, end), next: end + 2 }
  }
  for (;;) {
    const head = line(used)
    if (!head) break
    let at = head.next
    const args: string[] = []
    const n = Number(head.text.slice(1))
    while (args.length < n) {
      const size = line(at)
      if (!size) return { commands, used }
      const end = size.next + Number(size.text.slice(1))
      if (buffer.length < end + 2) return { commands, used }
      args.push(buffer.toString('utf8', size.next, end))
      at = end + 2
    }
    commands.push(args)
    used = at
  }
  return { commands, used }
}

export class PubSubServer {
  readonly sockets = new Map<net.Socket, Set<string>>()
  /** Every connection ever accepted. */
  accepted = 0
  /** Accept and immediately drop, like a server at its connection limit. */
  refuse = false
  private constructor(private readonly server: net.Server, readonly url: string, readonly ca?: string) {}

  static async start({ secure = false } = {}): Promise<PubSubServer> {
    const cert = secure ? selfSigned() : null
    const server = cert ? tls.createServer(cert) : net.createServer()
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address() as net.AddressInfo
    const self = new PubSubServer(server, `${secure ? 'rediss' : 'redis'}://localhost:${port}`, cert?.cert)
    server.on(secure ? 'secureConnection' : 'connection', (socket: net.Socket) => self.accept(socket))
    return self
  }

  get connections() {
    return this.sockets.size
  }

  subscribers(channel: string): number {
    return [...this.sockets.values()].filter(channels => channels.has(channel)).length
  }

  publish = (channel: string, message: string): void => {
    for (const [socket, channels] of this.sockets) {
      if (channels.has(channel)) socket.write(`*3\r\n${bulk('message')}${bulk(channel)}${bulk(message)}`)
    }
  }

  dropAll(): void {
    for (const socket of this.sockets.keys()) socket.destroy()
    this.sockets.clear()
  }

  async stop(): Promise<void> {
    this.dropAll()
    await new Promise(resolve => this.server.close(resolve))
  }

  private accept(socket: net.Socket): void {
    this.accepted++
    socket.on('error', () => {})
    if (this.refuse) return void socket.destroy()
    const channels = new Set<string>()
    this.sockets.set(socket, channels)
    socket.on('close', () => this.sockets.delete(socket))
    let pending = Buffer.alloc(0)
    socket.on('data', (chunk: Buffer) => {
      pending = Buffer.concat([pending, chunk])
      const { commands, used } = parse(pending)
      pending = pending.subarray(used)
      for (const [name, ...args] of commands) socket.write(this.reply(name.toUpperCase(), args, channels))
    })
  }

  private reply(name: string, args: string[], channels: Set<string>): string {
    if (name === 'SUBSCRIBE' || name === 'UNSUBSCRIBE') {
      return args.map(channel => {
        if (name === 'SUBSCRIBE') channels.add(channel)
        else channels.delete(channel)
        return `*3\r\n${bulk(name.toLowerCase())}${bulk(channel)}:${channels.size}\r\n`
      }).join('')
    }
    if (name === 'PING') return channels.size ? `*2\r\n${bulk('pong')}${bulk('')}` : '+PONG\r\n'
    return '+OK\r\n'
  }
}

/** Made at run time, so no private key is committed. */
function selfSigned(): { key: string; cert: string } {
  const dir = mkdtempSync(join(tmpdir(), 'adev-1293-'))
  try {
    execFileSync('openssl', [
      'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=localhost',
      '-addext', 'subjectAltName=DNS:localhost', '-keyout', join(dir, 'key'), '-out', join(dir, 'cert'),
    ], { stdio: 'ignore' })
    return { key: readFileSync(join(dir, 'key'), 'utf8'), cert: readFileSync(join(dir, 'cert'), 'utf8') }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
