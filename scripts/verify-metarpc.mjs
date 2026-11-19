// Read-only HonorPro acceptance probe. A session created here expires after ten minutes.
import { readFile } from 'node:fs/promises';

const privateDir = new URL('../.private/', import.meta.url);
const readConfig = async name => JSON.parse(await readFile(new URL(name, privateDir), 'utf8'));

async function verify() {
  const { apiKey, terminalId } = await readConfig('metarpc.json');
  if (typeof apiKey !== 'string' || !apiKey.trim() || apiKey.trim().toUpperCase() === 'TRIAL') {
    throw new Error('Set a personal apiKey in .private/metarpc.json');
  }
  const account = await readConfig('honorpro.json');
  if (String(account.login) !== '2001557' || account.server !== 'HonorPro-Server') {
    throw new Error('Expected HonorPro 2001557 on HonorPro-Server');
  }
  let id = terminalId;
  async function request(method, params = {}) {
    const url = new URL(method, 'https://mt5.mrpc.pro/');
    url.search = new URLSearchParams(params).toString();
    const response = await fetch(url, {
      headers: { APIKey: apiKey, ...(id ? { id } : {}) },
      redirect: 'error', signal: AbortSignal.timeout(method === 'ConnectEx' ? 135000 : 25000)
    });
    if (!response.ok) throw new Error(method + ' HTTP ' + response.status);
    const body = await response.json().catch(() => null);
    if (!body?.data || body.error?.errorCode || body.error?.errorMessage) {
      throw new Error(method + ' failed to return successful data');
    }
    return body.data;
  }
  try {
    if (!id) {
      const session = await request('ConnectEx', { user: account.login, password: account.password,
        mtClusterName: account.server, timeoutSeconds: 120, expiration: 10 });
      id = session.terminalInstanceGuid;
      if (!id) throw new Error('ConnectEx returned no terminal ID');
    }
    const status = await request('ConnectionStatus');
    const summary = await request('AccountSummary');
    if (!status.isConnected || status.server !== account.server || String(summary.accountLogin) !== String(account.login)) {
      throw new Error('HonorPro broker connection or account identity did not match');
    }
    const list = await request('SymbolList');
    const symbols = new Set(list.Symbols ?? list.symbols);
    if (!symbols.size) throw new Error('Empty symbol catalog');
    const contracts = new Set();
    for (let page = 1; contracts.size < symbols.size; page++) {
      const data = await request('SymbolParamsMany', { pageNumber: page, itemsPerPage: 100 });
      const before = contracts.size;
      for (const contract of data.symbolInfos ?? []) {
        if (symbols.has(contract.name) && Number.isInteger(contract.digits) && contract.tradeContractSize > 0) {
          contracts.add(contract.name);
        }
      }
      if (before === contracts.size) throw new Error('Catalog/specification mismatch: ' + contracts.size + '/' + symbols.size);
    }
    console.log('Verified account', account.login, account.server, 'with', contracts.size, 'contract specifications');
    const symbol = [...symbols].find(s => /^XAUUSD/i.test(s)) ?? [...symbols].find(s => /^EURUSD/i.test(s)) ?? [...symbols][0];
    const stream = new URL('wss://mt5.mrpc.pro/OnSymbolTick');
    stream.search = new URLSearchParams({ apikey: apiKey, id, symbolNames: symbol }).toString();
    await new Promise((resolve, reject) => {
      const ws = new WebSocket(stream);
      let previousTickTime;
      const timer = setTimeout(() => finish(new Error('No fresh tick received in 90 seconds')), 90000);
      function finish(error) {
        clearTimeout(timer);
        ws.onclose = ws.onerror = ws.onmessage = null;
        ws.close();
        if (error) reject(error); else resolve();
      }
      ws.onerror = () => finish(new Error('Tick WebSocket connection failed'));
      ws.onclose = () => finish(new Error('Tick WebSocket closed before verification'));
      ws.onmessage = event => {
        let data;
        try { data = JSON.parse(event.data); } catch { return; }
        const tick = data?.data?.symbolTick ?? data?.symbolTick;
        if (!tick || tick.symbol !== symbol || !(tick.bid > 0 && tick.ask >= tick.bid)) return;
        // HonorPro reports MT5 tick time on its broker clock, including in timeMsc.
        const brokerTime = Number(tick.timeMsc) || Date.parse(tick.time);
        const time = brokerTime - Number(summary.utcTimezoneServerTimeShiftMinutes) * 60000;
        if (!Number.isFinite(time) || Math.abs(Date.now() - time) > 60000) return;
        if (previousTickTime === undefined) {
          previousTickTime = time;
          return;
        }
        if (time <= previousTickTime) return;
        console.log('Verified successive pushed ticks', symbol, tick.bid, tick.ask, new Date(time).toISOString());
        finish();
      };
    });
  } finally {
    if (!terminalId && id) await request('Disconnect');
  }
}
verify().catch(error => {
  // Never print a fetch URL, which may carry a login credential.
  console.error(error instanceof TypeError || error instanceof SyntaxError ? 'Invalid configuration or transport failure' : error.message);
  process.exitCode = 1;
});
