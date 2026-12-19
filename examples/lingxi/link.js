import nacl from './nacl.js'

// The responder pins a fresh 16-byte connection challenge to the opening
// packet. Each subsequent box uses the same prefix and its own direction
// and counter. No counters are shared across reconnects.
export function channel(shared, challenge, client) {
  if (challenge.length !== 16) throw Error('bad challenge')
  const tx = new Uint8Array(24), rx = new Uint8Array(24)
  tx.set(challenge); rx.set(challenge)
  tx[16] = client ? 1 : 2
  rx[16] = client ? 2 : 1
  let sent = 0, received = 0
  return {
    wrap(data) {
      if (sent > 0xffffffff) throw Error('too many messages')
      new DataView(tx.buffer).setUint32(20, sent++)
      return nacl.box.after(data, tx, shared)
    },
    open(message) {
      if (received > 0xffffffff) throw Error('too many messages')
      new DataView(rx.buffer).setUint32(20, received)
      const data = nacl.box.open.after(message, rx, shared)
      if (!data) throw Error('invalid message')
      received++
      return data
    },
    clear() { shared.fill(0) }
  }
}

export function initiate(challenge, pin, ticket, random) {
  const keys = nacl.box.keyPair.fromSecretKey(random(32))
  const shared = nacl.box.before(new Uint8Array(pin), keys.secretKey)
  keys.secretKey.fill(0)
  const wire = channel(shared, challenge, true)
  const auth = wire.wrap(new Uint8Array(ticket))
  const hello = new Uint8Array(32 + auth.length)
  hello.set(keys.publicKey)
  hello.set(auth, 32)
  return { wire, hello }
}
