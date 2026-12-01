const hex16 = () => Math.floor(Math.random() * 0x10000).toString(16);

export const testIp = () => `2001:db8:${hex16()}:${hex16()}::${hex16()}`;
export const testIpv4 = () => `198.${18 + Math.floor(Math.random() * 2)}.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}`;

export const fromIp = (ip) => (url, init = {}) =>
  fetch(url, { ...init, headers: { ...(init.headers || {}), 'x-forwarded-for': ip } });
