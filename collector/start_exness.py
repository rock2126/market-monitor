"""Start the Exness read-only monitor with a private credential file.
Run this script using the Windows Python that has MetaTrader5 installed.
"""
import argparse
import json
import os
from pathlib import Path
import sys

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'collector'))

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--credentials',type=Path,default=ROOT/'.private/exness.json')
    parser.add_argument('--config',type=Path,default=ROOT/'collector/config.exness.json')
    parser.add_argument('--terminal',help='Actual terminal64.exe path')
    parser.add_argument('--worker-url')
    parser.add_argument('--check',action='store_true',help='Read account, real symbol mapping and a sample quote; no ingestion')
    args=parser.parse_args()
    with args.credentials.open(encoding='utf-8') as f:credentials=json.load(f)
    config_path=args.config if args.config.exists() else ROOT/'collector/config.exness.example.json'
    with config_path.open(encoding='utf-8') as f:config=json.load(f)
    source=next(s for s in config['sources'] if s['id']=='exness')
    source.update(login=credentials['login'],server=credentials['server'],passwordEnv='EXNESS_MT5_PASSWORD')
    if args.terminal:source['terminalPath']=args.terminal
    if args.worker_url:config['workerUrl']=args.worker_url
    os.environ['EXNESS_MT5_PASSWORD']=credentials['password']
    if sys.platform!='win32':raise SystemExit('MetaTrader5 Python requires Windows Python; run under Windows or a configured Wine environment')
    from bridge import Terminal,supervise
    if args.check:
        adapter=Terminal(source)
        output={'source':'exness','server':source['server'],'symbols':{},'contractCount':len(adapter.contracts())}
        for canonical in source['symbols']:
            mapping=source['symbols'][canonical]
            native=mapping['native'] if isinstance(mapping,dict) else mapping
            spec=adapter.mt5.symbol_info(native)
            tick=adapter.mt5.symbol_info_tick(native)
            output['symbols'][canonical]={'native':native,'point':spec.point,'digits':spec.digits,'currencyBase':spec.currency_base,'currencyProfit':spec.currency_profit,'tick':None if tick is None else {'bid':tick.bid,'ask':tick.ask,'time':tick.time_msc}}
        print(json.dumps(output,ensure_ascii=False,indent=2))
        adapter.mt5.shutdown()
    else:supervise(config,source)

if __name__=='__main__':main()
