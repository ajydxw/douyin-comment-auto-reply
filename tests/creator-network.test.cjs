const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const {startCreatorNetwork} = require('../creator-network.cjs');

test('the browser connection resolves only permitted HTTPS hosts and preserves tunnel bytes', async t => {
  const connect = net.connect;
  const peer = net.createServer(socket => socket.on('data', bytes => socket.write(bytes)));
  await new Promise(resolve => peer.listen(0, '127.0.0.1', resolve));
  t.after(() => peer.close());
  const resolved = [];
  t.mock.method(globalThis, 'fetch', async url => {
    resolved.push(url.searchParams.get('name'));
    if (resolved.length === 1) return {ok: false};
    return {ok: true, json: async () => ({Answer: [
      {type: 1, data: '198.18.0.70'}, {type: 1, data: '155.102.30.28'},
    ]})};
  });
  t.mock.method(net, 'connect', (port, address) => {
    assert.equal(port, 443);
    assert.equal(address, '155.102.30.28');
    return connect(peer.address().port, '127.0.0.1');
  });
  const connection = await startCreatorNetwork('https://1.1.1.1/dns-query');
  t.after(() => connection.close());

  function request(authority, payload = '') {
    return new Promise((resolve, reject) => {
      const client = connect(Number(new URL(connection.proxy.server).port), '127.0.0.1');
      let response = '';
      client.setTimeout(2500, () => client.destroy(new Error('Timed out waiting for the local connection')));
      client.on('error', reject);
      client.on('close', () => resolve(response));
      client.on('data', data => {
        response += data;
        if (payload && response.endsWith(payload)) client.destroy();
      });
      client.on('connect', () => client.write(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n\r\n${payload}`));
    });
  }
  assert.match(await request('creator.douyin.com.example.invalid:443'), /^HTTP\/1\.1 403/u);
  assert.match(await request('creator.douyin.com:80'), /^HTTP\/1\.1 403/u);
  assert.match(await request('creator.douyin.com:443'), /^HTTP\/1\.1 502/u);
  assert.match(await request('creator.douyin.com:443', 'opaque bytes'), /^HTTP\/1\.1 200 Connection Established\r\n\r\nopaque bytes$/u);
  assert.match(await request('creator.douyin.com:443', 'second request'), /second request$/u);
  assert.deepEqual(resolved, ['creator.douyin.com', 'creator.douyin.com']);
});

test('the browser connection fails over across candidate IPs and fallback DoH resolvers', async t => {
  const connect = net.connect;
  const peer = net.createServer(socket => socket.on('data', bytes => socket.write(bytes)));
  await new Promise(resolve => peer.listen(0, '127.0.0.1', resolve));
  t.after(() => peer.close());
  const triedUrls = [], triedIps = [];
  t.mock.method(globalThis, 'fetch', async url => {
    triedUrls.push(url.origin);
    if (url.origin === 'https://primary.invalid') return {ok: false};
    return {ok: true, json: async () => ({Answer: [
      {type: 1, data: '43.109.134.23'}, {type: 1, data: '43.109.134.16'},
    ]})};
  });
  t.mock.method(net, 'connect', (port, address) => {
    assert.equal(port, 443);
    triedIps.push(address);
    if (address === '43.109.134.23') {
      const broken = new (require('node:events').EventEmitter)();
      broken.setTimeout = () => {};
      broken.destroy = () => {};
      process.nextTick(() => broken.emit('error', new Error('ECONNREFUSED')));
      return broken;
    }
    return connect(peer.address().port, '127.0.0.1');
  });
  const connection = await startCreatorNetwork('https://primary.invalid/dns-query', ['https://backup.invalid/resolve']);
  t.after(() => connection.close());
  const reply = await new Promise((resolve, reject) => {
    const client = connect(Number(new URL(connection.proxy.server).port), '127.0.0.1');
    let data = '';
    client.setTimeout(2500, () => client.destroy(new Error('timeout')));
    client.on('error', reject);
    client.on('close', () => resolve(data));
    client.on('data', chunk => { data += chunk; if (data.endsWith('ok')) client.destroy(); });
    client.on('connect', () => client.write('CONNECT creator.douyin.com:443 HTTP/1.1\r\nHost: creator.douyin.com:443\r\n\r\nok'));
  });
  assert.match(reply, /^HTTP\/1\.1 200 Connection Established\r\n\r\nok$/u);
  assert.deepEqual(triedUrls, ['https://primary.invalid', 'https://backup.invalid']);
  assert.deepEqual(triedIps, ['43.109.134.23', '43.109.134.16']);
});

test('the browser connection prefers domestic 223.5.5.5 DoH for all Douyin hosts', async t => {
  const connect = net.connect;
  const peer = net.createServer(socket => socket.on('data', bytes => socket.write(bytes)));
  await new Promise(resolve => peer.listen(0, '127.0.0.1', resolve));
  t.after(() => peer.close());
  const triedUrls = [], triedIps = [];
  t.mock.method(globalThis, 'fetch', async url => {
    triedUrls.push(url.origin);
    return {ok: true, json: async () => ({Answer: [{type: 1, data: '221.231.92.86'}]})};
  });
  t.mock.method(net, 'connect', (port, address) => {
    assert.equal(port, 443);
    triedIps.push(address);
    return connect(peer.address().port, '127.0.0.1');
  });
  const connection = await startCreatorNetwork('https://1.1.1.1/dns-query', ['https://dns.google/resolve', 'https://223.5.5.5/resolve']);
  t.after(() => connection.close());
  const reply = await new Promise((resolve, reject) => {
    const client = connect(Number(new URL(connection.proxy.server).port), '127.0.0.1');
    let data = '';
    client.setTimeout(2500, () => client.destroy(new Error('timeout')));
    client.on('error', reject);
    client.on('close', () => resolve(data));
    client.on('data', chunk => { data += chunk; if (data.endsWith('ok')) client.destroy(); });
    client.on('connect', () => client.write('CONNECT creator.douyin.com:443 HTTP/1.1\r\nHost: creator.douyin.com:443\r\n\r\nok'));
  });
  assert.match(reply, /^HTTP\/1\.1 200 Connection Established\r\n\r\nok$/u);
  assert.deepEqual(triedUrls, ['https://223.5.5.5']);
  assert.deepEqual(triedIps, ['221.231.92.86']);
});
