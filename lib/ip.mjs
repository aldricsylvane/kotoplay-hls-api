import net from 'node:net';

export function normalizeIpAddress(address) {
  const value = String(address ?? '').trim().toLowerCase();
  if (value.startsWith('[') && value.endsWith(']')) return value.slice(1, -1);
  return value;
}

export function isPrivateAddress(address) {
  const ip = normalizeIpAddress(address).split('%')[0];
  const family = net.isIP(ip);
  if (family === 4) return isPrivateIpv4(ip);
  if (family === 6) return isPrivateIpv6(ip);
  return true;
}

function isPrivateIpv4(ip) {
  const octets = ip.split('.').map((part) => Number(part));
  if (octets.length !== 4 || octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)) {
    return true;
  }
  const [a, b, c] = octets;
  if (a === 0) return true;
  if (a === 10) return true;
  if (a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 0) return true;
  if (a === 192 && b === 168) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a === 198 && b === 51 && c === 100) return true;
  if (a === 203 && b === 0 && c === 113) return true;
  if (a >= 224) return true;
  return false;
}

function isPrivateIpv6(ip) {
  if (ip === '::' || ip === '::1') return true;
  if (ip.startsWith('::ffff:') || ip.startsWith('0:0:0:0:0:ffff:')) {
    const tail = ip.slice(ip.lastIndexOf(':ffff:') + 6);
    if (tail.includes('.')) return isPrivateIpv4(tail);
    const groups = tail.split(':');
    if (groups.length === 2) {
      const high = Number.parseInt(groups[0], 16);
      const low = Number.parseInt(groups[1], 16);
      if (!Number.isInteger(high) || !Number.isInteger(low)) return true;
      const v4 = [high >> 8, high & 0xff, low >> 8, low & 0xff].join('.');
      return isPrivateIpv4(v4);
    }
    return true;
  }
  const first = Number.parseInt(ip.split(':')[0] || '0', 16);
  if (!Number.isFinite(first)) return true;
  if ((first & 0xfe00) === 0xfc00) return true;
  if ((first & 0xffc0) === 0xfe80) return true;
  if ((first & 0xff00) === 0xff00) return true;
  if (ip.startsWith('2001:db8')) return true;
  return false;
}
