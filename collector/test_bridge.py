import unittest
from bridge import normalize

class NormalizationTest(unittest.TestCase):
    def test_terminal_volume_is_already_in_lots(self):
        row = normalize('a', 'BTCUSD', {'volume_min': .01, 'trade_contract_size': 1, 'swap_long': -2})
        self.assertEqual(row['volumeMin'], .01)
        self.assertEqual(row['swapLong'], -2)
        self.assertIsNone(row['currencyProfit'])

    def test_manager_volume_and_unknown_fields(self):
        row = normalize('a', 'EURUSD', {'VolumeMin': '100', 'VolumeMax': '200000', 'VolumeStep': '100', 'Custom': 'keep'}, True)
        self.assertEqual(row['volumeMin'], .01)
        self.assertEqual(row['volumeMax'], 20)
        self.assertEqual(row['volumeStep'], .01)
        self.assertEqual(row['raw']['Custom'], 'keep')

if __name__ == '__main__':
    unittest.main()

from conversion import instrument, convert_tick
from streams import decode_json_quote

class ConversionTest(unittest.TestCase):
    def test_cross_currency_requires_explicit_conversion(self):
        with self.assertRaises(ValueError):
            instrument({'symbols':{'BTCUSDT':'BTCUSD'}},'BTCUSDT')
        with self.assertRaises(ValueError):
            instrument({'symbols':{'BTCUSDT':{'native':'BTCUSD','nativeQuote':'USD','canonicalQuote':'USDT'}}},'BTCUSDT')

    def test_timestamped_rate_and_original_values(self):
        mapping={'native':'BTCUSD','nativeQuote':'USD','canonicalQuote':'USDT','priceMultiplier':1,'conversion':{'type':'http','url':'https://rate','maxAgeMs':1000}}
        tick={'bid':100,'ask':101,'point':.01,'time':1000}
        result=convert_tick(tick,mapping,lambda _: {'rate':1.01,'time':1000},1500)
        self.assertEqual(result['bid'],101)
        self.assertEqual(result['original']['bid'],100)
        with self.assertRaises(ValueError):convert_tick(tick,mapping,lambda _: {'rate':1,'time':1},1500)

    def test_ws_schema_uses_source_time_and_event_id(self):
        config={'symbols':{'EURUSD':'EURUSD'},'points':{'EURUSD':.00001},'fields':{'symbol':'data.s','bid':'data.b','ask':'data.a','time':'data.t','eventId':'data.id'}}
        tick=decode_json_quote({'data':{'s':'EURUSD','b':'1.08347','a':'1.08349','t':1000,'id':7}},config,9999)
        self.assertEqual(tick['time'],1000)
        self.assertEqual(tick['eventId'],'7')

from terminal_symbols import resolve_symbols
from types import SimpleNamespace

class BrokerSuffixTest(unittest.TestCase):
    def test_resolve_only_actual_symbols_with_matching_currencies(self):
        catalog=[SimpleNamespace(name='BTCUSDm',currency_base='BTC',currency_profit='USD'),SimpleNamespace(name='EURUSDm',currency_base='EUR',currency_profit='USD')]
        config={'symbols':{'BTCUSD':{'nativeCandidates':['BTCUSD','BTCUSDm'],'baseCurrency':'BTC','nativeQuote':'USD','canonicalQuote':'USD'},'XAUUSD':{'nativeCandidates':['XAUUSDm'],'baseCurrency':'XAU','nativeQuote':'USD','canonicalQuote':'USD'}}}
        result,unavailable=resolve_symbols(config,catalog)
        self.assertEqual(result['BTCUSD']['native'],'BTCUSDm')
        self.assertEqual(unavailable,['XAUUSD'])
        config['symbols']['BTCUSD']['nativeQuote']='USDT'
        with self.assertRaises(RuntimeError):resolve_symbols(config,catalog)
