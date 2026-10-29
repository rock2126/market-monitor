"""Reconcile raw real captures against normalized data, never substitute fixtures for real evidence.
Input: {"source":"...","mode":"terminal"|"http","contracts":[{"symbol":"...","raw":{...},"normalized":{...}}]}
"""
import argparse
import json
import sys
from decimal import Decimal
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'collector'))
from bridge import normalize

FIELDS=('contractSize','currencyBase','currencyProfit','currencyMargin','digits','point','volumeMin','volumeMax','volumeStep','stopsLevel','freezeLevel','swapLong','swapShort')
NUMERIC=set(FIELDS)-{'currencyBase','currencyProfit','currencyMargin'}

def reconcile(capture):
    report={'source':capture['source'],'realSample':capture.get('realSample',False),'results':[],'mismatches':0,'missing':0}
    for sample in capture['contracts']:
        expected=normalize(capture['source'],sample['symbol'],sample['raw'],capture['mode']=='http')
        actual=sample['normalized']
        for field in FIELDS:
            exp,got=expected.get(field),actual.get(field)
            if exp is None or got is None:
                state='missing';report['missing']+=1
            else:
                same=Decimal(str(exp))==Decimal(str(got)) if field in NUMERIC else exp==got
                state='match' if same else 'mismatch'
                if not same:report['mismatches']+=1
            report['results'].append({'symbol':sample['symbol'],'field':field,'expected':exp,'actual':got,'status':state})
    report['verified']=bool(capture.get('realSample')) and bool(report['results']) and not report['mismatches'] and not report['missing']
    return report

if __name__=='__main__':
    parser=argparse.ArgumentParser();parser.add_argument('capture');parser.add_argument('--output',default='reconciliation.json');args=parser.parse_args()
    with open(args.capture,encoding='utf-8') as handle:report=reconcile(json.load(handle))
    Path(args.output).write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8')
    print(json.dumps({key:value for key,value in report.items() if key!='results'},ensure_ascii=False))
    sys.exit(0 if report['verified'] else 1)
