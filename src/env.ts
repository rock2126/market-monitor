import type {QuoteRoom} from './worker';
import type {ContractRoom} from './contracts';
import type {MetaApiRoom,MetaApiCatalogRoom} from './providers/metaapi-room';
import type {MetaApiSymbolRoom} from './providers/metaapi-symbol-room';
import type {MetaApiStreamRoom} from './providers/metaapi-stream-room';
import type {LexAppStreamRoom} from './providers/lexapp-stream-room';
import type {LexAppCatalogRoom} from './providers/lexapp-catalog-room';
import type {LarkAlertRoom} from './lark-alerts';
export interface Env {
 METARPC_API_KEY?:string;METARPC_TERMINALS?:string;
 QUOTES:DurableObjectNamespace<QuoteRoom>; CONTRACTS:DurableObjectNamespace<ContractRoom>; METAAPI:DurableObjectNamespace<MetaApiRoom>;
 METAAPI_CATALOG:DurableObjectNamespace<MetaApiCatalogRoom>;
 METAAPI_SYMBOLS:DurableObjectNamespace<MetaApiSymbolRoom>;
 METAAPI_STREAM:DurableObjectNamespace<MetaApiStreamRoom>;
 LEXAPP_STREAM:DurableObjectNamespace<LexAppStreamRoom>;LEXAPP_CATALOG:DurableObjectNamespace<LexAppCatalogRoom>;
 LEXAPP_API_URL?:string;LEXAPP_WS_URL?:string;
 ALERTS:DurableObjectNamespace<LarkAlertRoom>;LARK_WEBHOOK_URL?:string;LARK_SIGNING_SECRET?:string;LARK_ALERTS_ENABLED?:string;ALERT_WATCH_SYMBOLS?:string;
 ASSETS:Fetcher; INGEST_TOKEN?:string; PORTAL_ACCESS_TOKEN?:string; PORTAL_PUBLIC_READ?:string; SOURCES:string; SYMBOLS:string;
 METAAPI_ACCOUNTS_JSON?:string; METAAPI_ACCOUNT_OVERRIDES_JSON?:string; METAAPI_TOKEN?:string; METAAPI_ACCOUNT_ID?:string; METAAPI_REGION?:string; METAAPI_DOMAIN?:string;
 METAAPI_EXPECTED_LOGIN?:string; METAAPI_EXPECTED_SERVER?:string; METAAPI_POLL_MS?:string;METAAPI_STREAMING?:string;
}
