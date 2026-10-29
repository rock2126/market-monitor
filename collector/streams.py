"""Public Binance best bid/ask and explicitly mapped JSON WebSocket adapters.
Private FIX and binary Lazer transports require the actual vendor protocol; no invented handshake.
"""
import json
import os
import time
import datetime as dt
from conversion import instrument,convert_tick

def at_path(data,path):
    for key in path.split('.'):
        data=data[int(key)] if isinstance(data,list) else data[key]
    return data

def decode_json_quote(data, config, received):
    fields=config['fields']
    native=str(at_path(data,fields['symbol']))
    canonical=next((key for key in config['symbols'] if instrument(config,key)['native']==native),None)
    if canonical is None:return None
    point=float(config['points'][canonical])
    timestamp=at_path(data,fields['time']) if fields.get('time') else None
    if timestamp is None:
        raise ValueError('source timestamp is required; receive time is not a source timestamp')
    unit=config.get('timeUnit','ms')
    if unit=='iso':timestamp=int(dt.datetime.fromisoformat(str(timestamp).replace('Z','+00:00')).timestamp()*1000)
    else:timestamp=int(float(timestamp)*{'ms':1,'s':1000,'us':.001,'ns':.000001}[unit])
    row=dict(symbol=canonical,bid=float(at_path(data,fields['bid'])),ask=float(at_path(data,fields['ask'])),time=timestamp,point=point)
    if fields.get('eventId'):row['eventId']=str(at_path(data,fields['eventId']))
    return row

def run_stream(global_config, config, request):
    import websocket
    base=global_config['workerUrl'].rstrip('/')
    token=os.environ[global_config.get('tokenEnv','INGEST_TOKEN')]
    mappings={key:instrument(config,key) for key in config['symbols']}
    headers=[f'{key}: {os.environ[value]}' for key,value in config.get('headersEnv',{}).items()]
    if config['type']=='binance':
        # Depth stream includes exchange event time E; spot bookTicker does not.
        streams='/'.join(m['native'].lower()+'@depth@100ms' for m in mappings.values())
        url=config.get('url','wss://data-stream.binance.vision/stream')+'?streams='+streams
    else:url=config['url']
    ws=websocket.create_connection(url,header=headers,timeout=30,enable_multithread=True)
    books={}
    try:
        for message in config.get('subscribe',[]):ws.send(json.dumps(message))
        if config['type']=='binance':
            for canonical,mapping in mappings.items():
                snap=request(config.get('restUrl','https://data-api.binance.vision')+'/api/v3/depth?symbol='+mapping['native']+'&limit=1000')
                books[mapping['native']]={'id':int(snap['lastUpdateId']),'bids':{p:q for p,q in snap['bids']},'asks':{p:q for p,q in snap['asks']}}
        while True:
            message=ws.recv()
            if not message:raise ConnectionError('WebSocket closed')
            if isinstance(message,bytes):raise ValueError('binary protocol requires a vendor-specific decoder')
            data=json.loads(message)
            received=int(time.time()*1000)
            if config['type']=='binance':
                data=data.get('data',data)
                if data.get('e')!='depthUpdate':continue
                native=data['s'];book=books[native]
                if int(data['u'])<=book['id']:continue
                if int(data['U'])>book['id']+1:raise ConnectionError('Binance depth sequence gap; reconnect and resnapshot')
                for side,key in [('bids','b'),('asks','a')]:
                    for price,qty in data[key]:
                        if float(qty)==0:book[side].pop(price,None)
                        else:book[side][price]=qty
                book['id']=int(data['u'])
                canonical=next(key for key,m in mappings.items() if m['native']==native)
                if not book['bids'] or not book['asks']:raise ConnectionError('Incomplete Binance order book')
                row=dict(symbol=canonical,bid=max(map(float,book['bids'])),ask=min(map(float,book['asks'])),point=float(config['points'][canonical]),time=int(data['E']),eventId=str(data['u']))
                # Bound memory and resnapshot before book depth can become incomplete.
                if max(len(book['bids']),len(book['asks']))>2000:raise ConnectionError('Depth buffer refresh required')
            else:
                try:row=decode_json_quote(data,config,received)
                except KeyError:
                    # Explicitly configured control / heartbeat messages are ignored.
                    if config.get('controlField') and at_path(data,config['controlField']) in config.get('controlValues',[]):continue
                    raise
                if row is None:continue
            row=convert_tick(row,mappings[row['symbol']],request,received)
            row['source']=config['id']
            # Synchronous delivery supplies back-pressure. Failed sends reconnect and resnapshot;
            # this monitoring stream is not a lossless audit archive.
            request(base+'/api/ingest',token,[row])
    finally:ws.close()
