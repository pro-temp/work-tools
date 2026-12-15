const LISTEN_REMOTES = new Set(['0.0.0.0:0', '[::]:0']);
const SYSTEM_PIDS = new Set([0, 4]);
// Docker Desktop and WSL relay forwarded ports; ending one drops every service behind it.
const FORWARDERS = new Set(['com.docker.backend.exe', 'com.docker.proxy.exe', 'vpnkit.exe', 'wslrelay.exe']);
// Display-only hints for telling several node/java/python listeners apart.
const LABELS = [
  ['Vite', /\bvite\b/i],
  ['Next.js', /[\\/]next[\\/]|\bnext\s+(dev|start)\b/i],
  ['Nuxt', /\bnuxi?\b/i],
  ['Angular', /@angular[\\/]cli|\bng\s+serve\b/i],
  ['Vue CLI', /vue-cli-service/i],
  ['Umi', /@umijs|\bumi\s+dev\b/i],
  ['Webpack', /webpack/i],
  ['Storybook', /storybook/i],
  ['NestJS', /@nestjs|\bnest\s+start\b/i],
  ['Spring Boot', /spring-boot|springframework\.boot/i],
  ['Tomcat', /org\.apache\.catalina/i],
  ['Uvicorn', /\buvicorn\b/i],
  ['Gunicorn', /\bgunicorn\b/i],
  ['Django', /manage\.py\s+runserver/i],
  ['Flask', /\bflask\b/i],
];

// netstat headers and state names are localized, so listening rows are recognized by structure:
// TCP, five columns, an unspecified remote endpoint and a numeric PID.
export function parseNetstat(text) {
  return text.split(/\r?\n/).flatMap(line => {
    const columns = line.trim().split(/\s+/);
    if (columns.length !== 5 || columns[0] !== 'TCP' || !LISTEN_REMOTES.has(columns[2]) || !/^\d+$/.test(columns[4])) return [];
    const local = columns[1];
    const separator = local.lastIndexOf(':');
    return [{ port: Number(local.slice(separator + 1)), address: local.slice(0, separator).replace(/^\[(.*)\]$/, '$1'), pid: Number(columns[4]) }];
  });
}

// PIDs come from parseNetstat digits only. -InputObject keeps a one-row result a JSON array.
export function processScript(pids) {
  const filter = pids.map(pid => `ProcessId=${pid}`).join(' OR ');
  return "$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue';[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);"
    + `ConvertTo-Json -Compress -InputObject @(Get-CimInstance Win32_Process -Filter '${filter}' | ForEach-Object { [ordered]@{ pid=$_.ProcessId; name=$_.Name; parentPid=$_.ParentProcessId; sessionId=$_.SessionId; `
    + "createdAt=$(if ($null -eq $_.CreationDate) { $null } else { $_.CreationDate.ToUniversalTime().ToString('o') }); command=$_.CommandLine } })";
}

// CIM leaves CommandLine null for processes the user cannot inspect and CreationDate null where Windows has none.
export function parseProcesses(text) {
  const value = JSON.parse(text);
  if (!Array.isArray(value)) throw new Error('The process query returned an invalid list');
  return value.map(item => {
    if (!Number.isInteger(item.pid) || typeof item.name !== 'string' || !Number.isInteger(item.parentPid) || !Number.isInteger(item.sessionId)
      || !(item.createdAt === null || typeof item.createdAt === 'string') || !(item.command === null || typeof item.command === 'string')) throw new Error('The process query returned an invalid row');
    return { pid: item.pid, name: item.name, parentPid: item.parentPid, sessionId: item.sessionId, createdAt: item.createdAt, command: item.command };
  });
}

// `processes` maps every listener PID to its CIM row, or null when the process exited before the query.
export function buildRows(listeners, processes, hostPids) {
  const groups = new Map();
  for (const { port, address, pid } of listeners) {
    const key = port + ':' + pid;
    const group = groups.get(key);
    if (group === undefined) groups.set(key, { port, pid, addresses: [address] });
    else if (!group.addresses.includes(address)) group.addresses.push(address);
  }
  return [...groups.values()].sort((a, b) => a.port - b.port || a.pid - b.pid).map(({ port, pid, addresses }) => {
    const info = processes.get(pid);
    const system = SYSTEM_PIDS.has(pid) || info?.sessionId === 0;
    return {
      port, pid, addresses: addresses.sort(), loopback: addresses.every(isLoopback), system,
      name: info?.name ?? null, label: info === null ? null : label(info), command: info?.command ?? null,
      createdAt: info?.createdAt ?? null, parentPid: info?.parentPid ?? null,
      blocked: system ? 'system' : hostPids.has(pid) ? 'host' : info === null || info.createdAt === null ? 'unknown' : FORWARDERS.has(info.name.toLowerCase()) ? 'forwarder' : null,
    };
  });
}

function isLoopback(address) {
  return address === '::1' || address.startsWith('127.');
}

function label(info) {
  const text = info.command ?? info.name;
  return LABELS.find(([, pattern]) => pattern.test(text))?.[0] ?? null;
}
