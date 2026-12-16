const http = require('node:http');
const net = require('node:net');

const douyinHosts = /(?:^|\.)(?:douyin\.com|douyinstatic\.com|douyinpic\.com|douyincdn\.com|amemv\.com|bytegoofy\.com|byted-static\.com|bytetos\.com|ibytedapm\.com|bytednsdoc\.com|bytedance\.com|yhgfb-cn-static\.com|zijieapi\.com|snssdk\.com|bytetcc\.com|bytescm\.com|byteimg\.com)$/u;
const nonPublic = new net.BlockList();
for (const [prefix, length] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3],
]) nonPublic.addSubnet(prefix, length);

async function startCreatorNetwork(resolver, fallbackResolvers = []) {
  const resolvers = [resolver, ...(Array.isArray(fallbackResolvers) ? fallbackResolvers : [])].filter(Boolean);
  const cache = new Map(), failedIps = new Map(), rrCursor = new Map(), clients = new Set();
  async function queryResolver(endpoint, host) {
    const url = new URL(endpoint);
    url.search = new URLSearchParams({name: host, type: 'A'});
    const response = await fetch(url, {
      headers: {accept: 'application/dns-json'}, redirect: 'error', signal: AbortSignal.timeout(5500),
    });
    if (!response.ok) return [];
    const record = await response.json();
    const seen = new Set(), ips = [];
    for (const row of record?.Answer || []) {
      if (row.type === 1 && net.isIPv4(row.data) && !nonPublic.check(row.data) && !seen.has(row.data)) {
        seen.add(row.data);
        ips.push(row.data);
      }
    }
    return ips;
  }
  const staticCdnHosts = /(?:^|\.)(?:douyinstatic\.com|douyinpic\.com|douyincdn\.com|bytegoofy\.com|byted-static\.com|bytetos\.com|ibytedapm\.com|byteimg\.com|bytescm\.com)$/u;
  function publicIPv4List(host) {
    const existing = cache.get(host);
    if (existing && existing.until > Date.now()) return existing.result;
    const orderedResolvers = staticCdnHosts.test(host)
      ? [...resolvers.filter(u => u.includes('223.5.5.5')), ...resolvers.filter(u => !u.includes('223.5.5.5'))]
      : resolvers;
    const entry = {
      until: Date.now() + 300000,
      result: (async () => {
        for (const endpoint of orderedResolvers) {
          const ips = await queryResolver(endpoint, host).catch(() => []);
          if (ips.length) return ips;
        }
        return [];
      })().then(ips => {
        if (!ips.length && cache.get(host) === entry) cache.delete(host);
        return ips;
      }),
    };
    cache.set(host, entry);
    return entry.result;
  }
  function connectCandidate(host, ips) {
    const now = Date.now();
    const healthy = ips.filter(ip => (failedIps.get(ip) || 0) <= now);
    const pool = healthy.length ? healthy : ips;
    const offset = (rrCursor.get(host) || 0) % pool.length;
    rrCursor.set(host, offset + 1);
    const rotated = [...pool.slice(offset), ...pool.slice(0, offset)];
    const ordered = rotated.slice(0, Math.min(4, rotated.length));
    return new Promise((resolve, reject) => {
      let index = 0;
      const attempt = () => {
        if (index >= ordered.length) { reject(new Error('All upstream IPs failed')); return; }
        const ip = ordered[index++];
        const upstream = net.connect(443, ip);
        let settled = false;
        const fail = () => {
          if (settled) return;
          settled = true;
          failedIps.set(ip, Date.now() + 60000);
          upstream.destroy();
          attempt();
        };
        upstream.setTimeout(4500, fail);
        upstream.once('error', fail);
        upstream.once('connect', () => {
          if (settled) { upstream.destroy(); return; }
          settled = true;
          upstream.setTimeout(0);
          upstream.removeListener('error', fail);
          resolve({upstream, ip});
        });
      };
      attempt();
    });
  }
  const server = http.createServer({headersTimeout: 10000}, (_request, response) => response.writeHead(405).end());
  server.on('connection', client => {
    clients.add(client);
    client.on('error', () => client.destroy());
    client.on('close', () => clients.delete(client));
  });
  server.on('connect', async (request, client, head) => {
    const host = /^([a-z0-9.-]+):443$/u.exec(request.url.toLowerCase())?.[1];
    if (!host || !douyinHosts.test(host)) {
      client.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      return;
    }
    const ips = await publicIPv4List(host);
    if (client.destroyed) return;
    if (!ips.length) {
      client.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n');
      return;
    }
    let upstream, selectedIp;
    try { ({upstream, ip: selectedIp} = await connectCandidate(host, ips)); }
    catch {
      if (!client.destroyed) client.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n');
      return;
    }
    if (client.destroyed) { upstream.destroy(); return; }
    // Under a local TUN proxy, TCP connect can succeed immediately while TLS stalls on a dead CDN IP.
    // Cool down any IP that fails to send its first upstream byte (TLS ServerHello) within 6s.
    let gotFirstByte = false;
    const firstByteTimer = setTimeout(() => {
      if (!gotFirstByte) {
        failedIps.set(selectedIp, Date.now() + 120000);
        upstream.destroy();
        client.destroy();
      }
    }, 6000);
    upstream.once('data', () => {
      gotFirstByte = true;
      clearTimeout(firstByteTimer);
      failedIps.delete(selectedIp);
    });
    const cleanup = () => clearTimeout(firstByteTimer);
    client.on('close', () => { cleanup(); upstream.destroy(); });
    upstream.on('error', () => {
      if (!gotFirstByte) failedIps.set(selectedIp, Date.now() + 120000);
      cleanup();
      client.destroy();
    });
    upstream.on('close', () => {
      if (!gotFirstByte) failedIps.set(selectedIp, Date.now() + 60000);
      cleanup();
      client.destroy();
    });
    // Only resolve the destination here. Chromium still performs the original TLS handshake.
    client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    if (head.length) upstream.write(head);
    client.pipe(upstream).pipe(client);
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return {
    proxy: {server: `http://127.0.0.1:${server.address().port}`},
    close: () => {
      for (const client of clients) client.destroy();
      return new Promise(resolve => server.close(resolve));
    },
  };
}

module.exports = {startCreatorNetwork};
