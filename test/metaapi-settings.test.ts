import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {Env} from '../src/env.ts';
import {providerSettings,providerSetupRequired,providerObjectName,providerCatalogName,activeMetaApiSource,METAAPI_SOURCES} from '../src/providers/metaapi-settings.ts';

const old={accountId:'old-vantage',region:'london',apiDomain:'agiliumtrade.ai',login:'123',server:'Vantage-Fixture',setupRequired:'server-profile'};
const replacement={accountId:'new-vantage',region:'new-york',apiDomain:'agiliumtrade.ai',login:'456',server:'New-Fixture'};
const honor={...old,accountId:'honor-account',server:'Honor-Fixture'};
const env={METAAPI_TOKEN:'fixture-token',METAAPI_ACCOUNTS_JSON:JSON.stringify({vantage:old,honorpro:honor})} as Env;

test('retired MT5 sources cannot resolve old registry entries or account overrides',()=>{
 assert.deepEqual(METAAPI_SOURCES,['honorpro','vantage']);
 for(const source of ['lex','exness','easymarkets']){
  const configured={...env,SOURCES:JSON.stringify([{id:source}]),METAAPI_ACCOUNTS_JSON:JSON.stringify({[source]:old}),METAAPI_ACCOUNT_OVERRIDES_JSON:JSON.stringify({[source]:replacement})};
  assert.equal(activeMetaApiSource(configured,source),false);
  assert.equal(providerSettings(configured,source).METAAPI_ACCOUNT_ID,undefined);
  assert.equal(providerSetupRequired(configured,source),undefined);
 }
});

test('a per-source account replacement updates all identity and endpoint fields without changing other sources',()=>{
 const updated={...env,METAAPI_ACCOUNT_OVERRIDES_JSON:JSON.stringify({vantage:replacement})};
 const result=providerSettings(updated,'vantage');
 assert.equal(result.METAAPI_ACCOUNT_ID,replacement.accountId);
 assert.equal(result.METAAPI_REGION,replacement.region);
 assert.equal(result.METAAPI_EXPECTED_LOGIN,replacement.login);
 assert.equal(result.METAAPI_EXPECTED_SERVER,replacement.server);
 assert.equal(result.METAAPI_DOMAIN,replacement.apiDomain);
 assert.equal(result.METAAPI_TOKEN,'fixture-token');
 assert.deepEqual(providerSettings(updated,'honorpro'),{...updated,METAAPI_ACCOUNT_ID:honor.accountId,METAAPI_REGION:honor.region,METAAPI_DOMAIN:honor.apiDomain,METAAPI_EXPECTED_LOGIN:honor.login,METAAPI_EXPECTED_SERVER:honor.server});
 assert.equal(providerSetupRequired(updated,'vantage'),undefined);
 assert.equal(providerSetupRequired(updated,'honorpro'),'server-profile');
});

test('missing overrides retain the registry; invalid replacement configuration never falls back to a stale account',()=>{
 assert.equal(providerSettings(env,'vantage').METAAPI_ACCOUNT_ID,old.accountId);
 for(const value of ['invalid-json','null',JSON.stringify({vantage:null})]){
  assert.equal(providerSettings({...env,METAAPI_ACCOUNT_OVERRIDES_JSON:value},'vantage').METAAPI_ACCOUNT_ID,undefined);
 }
 assert.equal(providerSettings({...env,METAAPI_ACCOUNT_OVERRIDES_JSON:JSON.stringify({vantage:{}})},'vantage').METAAPI_ACCOUNT_ID,undefined);
});

test('account replacement isolates collector and catalog state while other sources retain their running objects',()=>{
 const streaming={...env,METAAPI_STREAMING:'true'};
 const updated={...streaming,METAAPI_ACCOUNT_OVERRIDES_JSON:JSON.stringify({vantage:replacement})};
 assert.equal(providerObjectName(streaming,'vantage'),'stream-v5:vantage');
 assert.equal(providerObjectName(updated,'vantage'),'stream-v5:vantage:account:new-vantage');
 assert.equal(providerCatalogName(updated,'vantage'),'vantage:account:new-vantage');
 assert.equal(providerObjectName(updated,'honorpro'),providerObjectName(streaming,'honorpro'));
 assert.equal(providerCatalogName(updated,'honorpro'),providerCatalogName(streaming,'honorpro'));
});

test('a replacement awaiting server setup disables the retired account and isolates its old connection state',()=>{
 const pending={login:'80000000',server:'New-Server-Fixture',setupRequired:'server-profile'};
 const updated={...env,METAAPI_STREAMING:'true',METAAPI_ACCOUNT_OVERRIDES_JSON:JSON.stringify({vantage:pending})};
 const result=providerSettings(updated,'vantage');
 assert.equal(result.METAAPI_ACCOUNT_ID,undefined);
 assert.equal(result.METAAPI_EXPECTED_LOGIN,pending.login);
 assert.equal(result.METAAPI_EXPECTED_SERVER,pending.server);
 assert.equal(providerSetupRequired(updated,'vantage'),'server-profile');
 assert.equal(providerObjectName(updated,'vantage'),'stream-v5:vantage:setup:80000000:New-Server-Fixture');
 assert.equal(providerCatalogName(updated,'vantage'),'vantage:setup:80000000:New-Server-Fixture');
 assert.equal(providerObjectName(updated,'honorpro'),'stream-v5:honorpro');
});
