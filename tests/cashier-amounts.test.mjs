import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';
import {test} from 'node:test';
import {PGlite} from '@electric-sql/pglite';

const money=['usd','ves','cop','discounts','payments','without_rate','sale_ids'];
const noAmounts=summary=>{
  for(const key of money)assert.equal(key in summary,false,'la cajera no debe recibir '+key);
  for(const product of summary.products)assert.equal('subtotal' in product,false);
};

test('cajeras ven ventas, unidades y productos sin montos; administración ve todo',async t=>{
  const db=await PGlite.create();t.after(()=>db.close());
  const admin='11111111-1111-4111-8111-111111111111',cashier='22222222-2222-4222-8222-222222222222';
  await db.exec(`create role anon;create role authenticated;create schema auth;create table auth.users(id uuid primary key,email text);
    create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
    grant usage on schema auth to authenticated;insert into auth.users values('${admin}','a@fixture'),('${cashier}','c@fixture');`);
  const dir=new URL('../supabase/migrations/',import.meta.url);
  for(const n of(await readdir(dir)).sort())await db.exec(await readFile(new URL(n,dir),'utf8'));
  await db.exec(`insert into public.profiles(id,username,role,register_no)values('${admin}','admin','admin',null),('${cashier}','caja1','cashier',1);`);
  const as=async id=>{await db.exec('reset role');await db.query("select set_config('request.jwt.claim.sub',$1,false)",[id]);await db.exec('set role authenticated');};
  const rpc=async(expr,args=[])=>(await db.query('select '+expr+' as r',args)).rows[0].r;

  await as(admin);const product=await rpc('public.save_product($1)',[{code:'MONTO',name:'Producto de prueba',price:5}]);await rpc("public.set_rate(100,3000,'Prueba')");
  await as(cashier);const shift=crypto.randomUUID();await rpc('public.open_register_shift($1)',[shift]);const grant=await rpc('public.authorize_device()');
  await rpc('public.confirm_sale($1)',[{id:crypto.randomUUID(),grant_id:grant.id,occurred_at:new Date().toISOString(),rate_id:grant.catalog.rate.id,customer_id:null,stale_confirmed:false,discount:'0',
    items:[{product_id:product,price_id:grant.catalog.products[0].price_id,quantity:2}],payments:[{currency:'USD',method:'cash',amount:'10',change_amount:'0'}]}]);
  await rpc('public.close_register_shift($1)',[shift]);
  const day=new Date().toLocaleDateString('en-CA',{timeZone:'America/Caracas'});

  const [turn]=await rpc('public.register_shift_day($1)',[day]);
  assert.equal(turn.summary.sales,1);assert.equal(turn.summary.units,2);
  assert.deepEqual(turn.summary.products.map(p=>[p.name,p.units]),[['Producto de prueba',2]]);
  noAmounts(turn.summary);noAmounts(turn.closure.summary);assert.equal(turn.changed,false);
  const [box]=await rpc('public.register_day($1)',[day]);noAmounts(box.summary);
  const [overview]=await rpc('public.register_overview()');noAmounts(overview.summary);assert.equal(overview.summary.units,2);
  await assert.rejects(rpc('private.register_shift_day_full($1)',[day]),/permission denied/);

  await as(admin);
  const [full]=await rpc('public.register_shift_day($1)',[day]);
  assert.equal(full.summary.usd,10);assert.equal(full.closure.summary.usd,10);assert.equal(full.summary.products[0].subtotal,10);
  assert.equal(full.summary.payments.length,1);
  assert.equal((await rpc('public.register_overview()'))[0].summary.usd,10);
  await db.exec('set role anon');await assert.rejects(rpc('public.register_shift_day($1)',[day]),/permission denied/);
});
