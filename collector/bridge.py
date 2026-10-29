"""One isolated process per MT5 terminal / HTTP source. Python 3.10+."""
import datetime as dt
import json
import logging
import multiprocessing as mp
import os
import signal
import sys
import time
import threading
import urllib.request
import urllib.parse
from conversion import instrument, convert_tick
from terminal_symbols import resolve_symbols

LOG = logging.getLogger('quote-collector')


def request(url, token=None, data=None):
    headers = {'Content-Type': 'application/json'}
    if token:
        headers['Authorization'] = 'Bearer ' + token
    req = urllib.request.Request(url, headers=headers,
                                 data=None if data is None else json.dumps(data, allow_nan=False).encode())
    opener=urllib.request.build_opener(urllib.request.ProxyHandler({})) if urllib.parse.urlparse(url).hostname in ('localhost','127.0.0.1','::1') else urllib.request.build_opener()
    with opener.open(req, timeout=30) as response:
        return json.load(response)


def normalize(source, symbol, raw, manager=False):
    def get(terminal, sdk):
        return raw.get(sdk if manager else terminal)
    def volume(terminal, sdk):
        value = get(terminal, sdk)
        return None if value is None else float(value) / (10000 if manager else 1)
    return dict(source=source, symbol=symbol, name=get('description', 'Description'),
                category=get('path', 'Path'), contractSize=get('trade_contract_size', 'ContractSize'),
                currencyBase=get('currency_base', 'CurrencyBase'),
                currencyProfit=get('currency_profit', 'CurrencyProfit'),
                currencyMargin=get('currency_margin', 'CurrencyMargin'), digits=get('digits', 'Digits'),
                point=get('point', 'Point'), volumeMin=volume('volume_min', 'VolumeMin'),
                volumeMax=volume('volume_max', 'VolumeMax'), volumeStep=volume('volume_step', 'VolumeStep'),
                stopsLevel=get('trade_stops_level', 'StopsLevel'), freezeLevel=get('trade_freeze_level', 'FreezeLevel'),
                swapLong=get('swap_long', 'SwapLong'), swapShort=get('swap_short', 'SwapShort'), raw=raw)


class Terminal:
    def __init__(self, config):
        import MetaTrader5 as mt5
        self.mt5 = mt5
        self.lock = threading.RLock()
        kwargs = {'path': config['terminalPath'], 'portable':config.get('portable',False), 'timeout':config.get('initializeTimeoutMs',60000)}
        if config.get('login'):
            kwargs.update(login=int(config['login']), server=config['server'],
                          password=os.environ[config['passwordEnv']])
        if not mt5.initialize(**kwargs):
            raise RuntimeError(f'MT5 initialize failed: {mt5.last_error()}')
        info=mt5.account_info()
        if info is None or config.get('login') and int(info.login)!=int(config['login']):
            mt5.shutdown();raise RuntimeError('MT5 account identity mismatch')
        if config.get('server') and info.server!=config['server']:
            mt5.shutdown();raise RuntimeError('MT5 server identity mismatch')
        self.expected_login=int(info.login)
        self.expected_server=info.server
        catalog=mt5.symbols_get()
        if catalog is None:raise RuntimeError('MT5 symbol catalog unavailable')
        config['symbols'],unavailable=resolve_symbols(config,catalog)
        for canonical in unavailable:LOG.warning('Skipping unavailable instrument: %s',canonical)
        self.mapping = config['symbols']
        self.watermarks = {}
        for canonical in self.mapping:
            native=instrument(config,canonical)['native']
            if not mt5.symbol_select(native, True):
                raise RuntimeError(f'Cannot select {native}')

    def contracts(self, progress=None):
        with self.lock:
            rows = self.mt5.symbols_get()
        if rows is None:
            raise RuntimeError(f'symbols_get failed: {self.mt5.last_error()}')
        if progress: progress(len(rows),len(rows))
        return [(s.name, s._asdict()) for s in rows]

    def ticks(self, canonical, native):
        with self.lock:
            return self._ticks(canonical, native)

    def _ticks(self, canonical, native):
        account=self.mt5.account_info()
        if account is None or int(account.login)!=self.expected_login or account.server!=self.expected_server:
            raise RuntimeError('MT5 account disconnected or changed; refusing quote collection')
        # Read actual ticks since the previous poll, rather than inventing sample timestamps.
        start = self.watermarks.get(native, int(time.time() * 1000) - 1000)
        rows = self.mt5.copy_ticks_from(native, dt.datetime.fromtimestamp(start / 1000, dt.timezone.utc),
                                        2000, self.mt5.COPY_TICKS_ALL)
        if rows is None:
            raise RuntimeError(f'copy_ticks_from failed: {self.mt5.last_error()}')
        info = self.mt5.symbol_info(native)
        if info is None:
            raise RuntimeError(f'symbol_info failed: {native}')
        result = []
        ordinals={}
        for row in rows:
            timestamp = int(row['time_msc'])
            if timestamp < start:
                continue
            ordinal=ordinals.get(timestamp,0);ordinals[timestamp]=ordinal+1
            result.append(dict(eventId=f'{native}:{timestamp}:{ordinal}',symbol=canonical, bid=float(row['bid']), ask=float(row['ask']),
                               time=timestamp, point=info.point))
        if len(rows):
            self.watermarks[native] = int(rows[-1]['time_msc'])
        return result


class Http:
    def __init__(self, config):
        self.config = config
        self.base = config['baseUrl'].rstrip('/')
        self.token = os.environ.get(config.get('apiTokenEnv', ''))
        self.specs = {}

    def query(self, operation, **kwargs):
        return request(self.base + '/api/v1/manager/queries', self.token,
                       dict(operation=operation, **kwargs))['data']

    def contracts(self, progress=None):
        # Catalog supplies metadata; SYMBOL supplies account-group effective volume/contract settings.
        catalog = request(self.base + '/api/v1/symbols', self.token)['data']
        result = []
        for index, item in enumerate(catalog):
            if progress: progress(index,len(catalog))
            symbol = item['venueSymbolRef']
            raw = self.query('SYMBOL', group=self.config['group'], symbol=symbol)
            raw.update(Description=item.get('description'), Path=item.get('symbolPath'),
                       CurrencyBase=item.get('baseCurrency'))
            self.specs[symbol] = raw
            result.append((symbol, raw))
        return result

    def ticks(self, canonical, native):
        tick = self.query('TICK', login=str(self.config['login']), symbol=native)
        spec = self.specs.get(native)
        if spec is None:
            spec = self.query('SYMBOL', group=self.config['group'], symbol=native)
            self.specs[native] = spec
        point = spec.get('Point')
        if point is None:
            point = 10 ** -int(spec['Digits'])
        return [dict(symbol=canonical, bid=float(tick['Bid']), ask=float(tick['Ask']),
                     time=int(tick['SourceTimeMsc']), point=float(point))]


def run_source(global_config, config):
    source = config['id']
    base = global_config['workerUrl'].rstrip('/')
    token = os.environ[global_config.get('tokenEnv', 'INGEST_TOKEN')]
    adapter = Terminal(config) if config['type'] == 'terminal' else Http(config)
    seen = {}
    cache = {}
    last_contracts = 0

    def sync(symbols=None, progress=None):
        nonlocal cache, last_contracts
        fresh = {}
        # Always fetch the complete source snapshot, preserving rows outside a filtered update.
        for symbol, raw in adapter.contracts(progress):
            row = normalize(source, symbol, raw, config['type'] == 'http')
            override = config.get('overrides', {}).get(symbol, {})
            for key in ('name', 'category', 'stopsLevel', 'volumeMin', 'volumeMax', 'volumeStep', 'swapLong', 'swapShort'):
                if key in override:
                    row[key] = override[key]
            if override:
                row['masterOverride'] = override
            fresh[symbol] = row
        if symbols and cache:
            for symbol in symbols:
                if symbol in fresh:
                    cache[symbol] = fresh[symbol]
                else:
                    cache.pop(symbol, None)
        else:
            cache = fresh
        request(base + '/api/contracts/ingest', token, dict(source=source, contracts=list(cache.values())))
        if not symbols:
            last_contracts = time.monotonic()
        LOG.info('%s synced %s contracts', source, len(cache))

    def contracts_loop():
        while True:
            try:
                handled=False
                jobs = request(base + '/api/contracts/jobs', token)['jobs']
                for job in jobs:
                    if job['source'] != source:
                        continue
                    if job.get('status') not in ('queued','running'):
                        continue
                    if job.get('status')=='running' and not job.get('offline'):
                        continue
                    handled=True
                    claimed=request(base+'/api/contracts/claim',token,dict(source=source,id=job['id']))['job']
                    identity=dict(source=source,id=job['id'],lease=claimed['lease'])
                    last_progress=[0]
                    def progress(completed,total):
                        if time.monotonic()-last_progress[0]>=5 or completed==total:
                            request(base+'/api/contracts/progress',token,dict(**identity,completed=completed,total=total))
                            last_progress[0]=time.monotonic()
                    try:
                        sync(job['symbols'],progress)
                        request(base+'/api/contracts/ack',token,dict(**identity,completed=len(cache),total=len(cache)))
                    except Exception as exc:
                        request(base+'/api/contracts/progress',token,dict(**identity,error=str(exc)))
                if not handled and (not last_contracts or time.monotonic()-last_contracts>global_config.get('contractIntervalSeconds',3600)):
                    sync()
            except Exception as exc:
                LOG.warning('%s contract sync failed: %s', source, exc)
            time.sleep(5)

    threading.Thread(target=contracts_loop, daemon=True).start()
    while True:
        started = time.monotonic()
        checkpoints = dict(adapter.watermarks) if isinstance(adapter, Terminal) else None
        try:
            # Quotes do not wait on the initial contract catalog.
            batch = []
            for canonical in config['symbols']:
                mapping=instrument(config,canonical)
                native=mapping['native']
                try:
                    begin = time.monotonic()
                    ticks = adapter.ticks(canonical, native)
                    latency = round((time.monotonic() - begin) * 1000, 2)
                    for tick in ticks:
                        key = (canonical,tick.get('eventId'),tick['time'],tick['bid'],tick['ask'])
                        if key in seen or tick['bid'] <= 0 or tick['ask'] < tick['bid']:
                            continue
                        tick=convert_tick(tick,mapping,request,int(time.time()*1000))
                        tick.update(source=source, latencyMs=latency)
                        batch.append(tick)
                except Exception as exc:
                    LOG.warning('%s %s quote error: %s', source, native, exc)
            # Only mark delivered ticks after a successful response; retry failed batches next poll.
            for index in range(0, len(batch), 200):
                part = batch[index:index + 200]
                request(base + '/api/ingest', token, part)
                for tick in part:
                    seen[(tick['symbol'],tick.get('eventId'),tick['time'],tick['bid'],tick['ask'])] = time.monotonic()
            seen = {k: v for k, v in seen.items() if time.monotonic() - v < 120}
        except Exception as exc:
            if checkpoints is not None:
                adapter.watermarks = checkpoints
            LOG.warning('%s collection failed: %s', source, exc)
        time.sleep(max(.05, global_config.get('pollSeconds', .5) - (time.monotonic() - started)))


def supervise(global_config, config):
    logging.basicConfig(level=logging.INFO, format='%(asctime)s %(levelname)s %(message)s')
    while True:
        try:
            if config['type'] in ('binance','json-ws'):
                from streams import run_stream
                run_stream(global_config,config,request)
            elif config['type'] in ('terminal','http'):
                run_source(global_config, config)
            else:
                raise ValueError('Unsupported source transport; configure the actual vendor adapter')
        except KeyboardInterrupt:
            return
        except Exception as exc:
            LOG.error('%s reconnecting after error: %s', config['id'], exc)
            time.sleep(5)


def main():
    with open(sys.argv[1] if len(sys.argv) > 1 else 'config.json', encoding='utf-8') as handle:
        config = json.load(handle)
    processes = [mp.Process(target=supervise, args=(config, source)) for source in config['sources']]
    for process in processes:
        process.start()
    def stop(*_):
        for process in processes:
            process.terminate()
        for process in processes:
            process.join()
        sys.exit(0)
    signal.signal(signal.SIGINT, stop)
    signal.signal(signal.SIGTERM, stop)
    for process in processes:
        process.join()


if __name__ == '__main__':
    mp.freeze_support()
    main()
